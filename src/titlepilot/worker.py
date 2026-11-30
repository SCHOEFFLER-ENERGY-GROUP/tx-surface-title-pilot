"""Run the tract packages title agents upload on the website (see supabase/portal.sql and web/).

  titlepilot worker            keep checking for submitted packages and run each one (Ctrl+C to stop)
  titlepilot worker --once     run whatever is waiting, then stop

For each package it:
  1. takes the oldest submitted package from the queue (two workers never get the same one),
  2. downloads its files from Storage into work/packages/<package>/<tract>/, with a tracts.csv from what the
     agent typed on the website (acreage, county, legal description),
  3. indexes the files straight away (searchable before they are read, with each PDF page's text),
  4. runs the tract as `titlepilot run` does, indexing each document's reading as soon as it is read and
     showing the progress on the website,
  5. indexes the finished run: readings, parties, flags, title report and review workbook.

A package the program won't run (missing files, folder name not matching the intake form...) goes back to
the agent as 'returned' with the problems listed, just as `titlepilot run` prints them. The API key never
leaves this machine; the website only ever sees results.
"""
import csv
import shutil
import socket
import time
from datetime import datetime, timezone
from pathlib import Path, PurePosixPath

from .extract import DEFAULT_MODEL
from .index import _parties, document_row, index_tract, page_row, run_uuid, sha256
from .pipeline import run_tract
from .supa import object_key


def _now():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def safe_rel(rel: str) -> PurePosixPath:
    """A path inside the tract folder; refuses absolute paths and '..'."""
    p = PurePosixPath(rel.replace("\\", "/"))
    if p.is_absolute() or not p.parts or any(part in ("..", "") or ":" in part for part in p.parts):
        raise ValueError(f"Unsafe file path in package: {rel!r}")
    return p


class Job:
    """One package being run: keeps the website's row up to date and collects the log."""

    def __init__(self, sb, pkg, log=print, every=10):
        self.sb, self.pkg, self.echo, self.every = sb, pkg, log, every
        self.lines, self.problems, self.last = [], [], 0.0

    def log(self, line=""):
        self.echo(line)
        self.lines.append(str(line))
        text = str(line).strip()
        if text.startswith("PACKAGE: "):
            self.problems.append(text[len("PACKAGE: "):])

    def update(self, force=False, **values):
        if not force and not values and time.monotonic() - self.last < self.every:
            return
        values = {"heartbeat_at": _now(), "log": "\n".join(self.lines[-2000:]), **values}
        self.sb.update("packages", {"id": self.pkg["id"]}, values)
        self.last = time.monotonic()


def download(sb, pkg, files, root: Path) -> Path:
    """The package's files, as the agent's folder, under root/<package>/<tract>/."""
    base = Path(root) / str(pkg["id"])
    if base.exists():
        shutil.rmtree(base)                 # a fresh copy each time the package runs
    folder = base / pkg["tract_id"]
    folder.mkdir(parents=True)
    for f in files:
        dest = folder.joinpath(*safe_rel(f["rel_path"]).parts)
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_bytes(sb.download(f["storage_path"]))
    if any(pkg.get(k) for k in ("acreage", "county", "legal_description")):
        with open(base / "tracts.csv", "w", newline="", encoding="utf-8") as fh:
            w = csv.writer(fh)
            w.writerow(["tract_id", "acreage", "county", "legal_description"])
            w.writerow([pkg["tract_id"], pkg.get("acreage") or "", pkg.get("county") or "",
                        pkg.get("legal_description") or ""])
    return folder


def live_indexer(sb, db, job, folder, tract):
    """progress() for run_tract: indexes each reading as it comes in and moves the website's progress bar."""
    state = {"rid": None}

    def progress(event, info):
        if event == "reading":
            started = db.conn.execute("SELECT started_at FROM runs WHERE id = ?", (info["run_id"],)).fetchone()[0]
            state["rid"] = run_uuid(tract, info["run_id"], started)
            sb.upsert("runs", [{"run_id": state["rid"], "tract_id": tract, "local_run_id": info["run_id"],
                                "started_at": started, "model": db.conn.execute(
                                    "SELECT model FROM runs WHERE id = ?", (info["run_id"],)).fetchone()[0]}], "run_id")
            job.update(force=True, progress_done=0, progress_total=info["total"],
                       progress_note=f"Reading {info['total']} documents")
        elif event in ("document", "document_failed"):
            note = f"Read {info['file_name']}" if event == "document" else f"Could not read {info['file_name']}"
            if event == "document":
                path = folder / info["file_name"]
                key = object_key("tracts", tract, "originals", info["file_name"])
                digest = sha256(path)
                row = document_row(tract, key, path, info["file_name"], digest, info["reading"],
                                   info["record"], state["rid"], None)
                if info.get("page_text") is not None:
                    row["text_indexed_sha"] = f"{digest}:run"
                saved = sb.upsert("documents", [row], "storage_path")
                if saved:
                    doc_id = saved[0]["id"]
                    sb.delete("parties", "document_id", [doc_id])
                    sb.insert("parties", [dict(p, document_id=doc_id, tract_id=tract) for p in
                                          _parties(info["record"], "grantor") + _parties(info["record"], "grantee")])
                    if info.get("page_text") is not None:     # this document's full page text, right away
                        sb.delete("pages", "document_id", [doc_id])
                        sb.insert("pages", [page_row(doc_id, tract, p) for p in info["page_text"]])
            job.update(force=True, progress_done=info["n"], progress_total=info["total"], progress_note=note)
        elif event == "rules":
            job.update(force=True, progress_note="Building the chain, checking the rules and writing the report")

    return progress


def process(sb, pkg, cfg, db, root="work/packages", out_dir="output", mock=False, model=DEFAULT_MODEL,
            force=False, notify_team=True, log=print, transcribe=True, transcribe_model=None) -> str:
    """Run one claimed package. Returns its final status: done, returned or failed."""
    job = Job(sb, pkg, log)
    tract = pkg["tract_id"]
    try:
        files = sb.select("package_files", package_id=pkg["id"])
        job.log(f"Package {pkg['id']}: tract {tract}, {len(files)} files")
        job.update(force=True, progress_note=f"Downloading {len(files)} files")
        folder = download(sb, pkg, files, root)

        job.update(force=True, progress_note="Indexing the files")
        r = index_tract(folder, sb, None, log=job.log, already_uploaded={f["storage_path"] for f in files},
                        page_text=True)
        job.log(f"  Indexed {r['files']} files ({r['text_pages']} pages with text)")

        res = run_tract(folder, cfg, db, out_dir, mock=mock, model=model, force=force, log=job.log,
                        notify_team=notify_team, progress=live_indexer(sb, db, job, folder, tract),
                        transcribe=transcribe, transcribe_model=transcribe_model)
        if res is None:
            job.update(force=True, status="returned", problems=job.problems or ["The package could not be run"],
                       progress_note="Sent back: fix the problems listed and submit again", finished_at=_now())
            return "returned"

        job.update(force=True, progress_note="Saving the results")
        r = index_tract(folder, sb, db, run_id=res["run_id"], out_dir=out_dir, rules=cfg.rules, log=job.log,
                        page_text=True)
        rid = run_uuid(tract, res["run_id"], db.conn.execute(
            "SELECT started_at FROM runs WHERE id = ?", (res["run_id"],)).fetchone()[0])
        owner = ", ".join(res["chain"].get("current_owner") or []) or "not found"
        job.log(f"  Run {res['run_id']}: {res['instruments']} instruments, current owner {owner}, "
                f"{len(res['flags'])} flags")
        job.update(force=True, status="done", run_id=rid, finished_at=_now(),
                   progress_note=f"Done: {res['instruments']} instruments, {len(res['flags'])} flags")
        return "done"
    except Exception as e:                  # report it on the website rather than stop the worker
        job.log(f"  FAILED: {type(e).__name__}: {e}")
        try:
            job.update(force=True, status="failed", error=f"{type(e).__name__}: {e}", finished_at=_now(),
                       progress_note="Failed")
        except Exception as e2:
            log(f"  Could not record the failure on the website: {e2}")
        return "failed"


def run_worker(sb, cfg, db, once=False, poll=30, name=None, log=print, **kw):
    """Take and run packages until stopped (or, with once, until the queue is empty)."""
    name = name or socket.gethostname()
    log(f"Worker {name}: checking for submitted packages every {poll}s (Ctrl+C to stop)")
    done = 0
    while True:
        claimed = sb.rpc("claim_package", worker_name=name)
        if not claimed:
            if once:
                break
            time.sleep(poll)
            continue
        pkg = claimed[0] if isinstance(claimed, list) else claimed
        status = process(sb, pkg, cfg, db, log=log, **kw)
        log(f"Package {pkg['id']} ({pkg['tract_id']}): {status}")
        done += 1
    return done
