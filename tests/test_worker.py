"""The website worker: takes a submitted package, runs it and indexes it as it goes (stand-in Supabase)."""
import uuid
from pathlib import Path

import pytest

from titlepilot.config import load_config
from titlepilot.db import DB
from titlepilot.pages import page_texts
from titlepilot.sample import TRACT, make_sample_tract
from titlepilot.supa import object_key
from titlepilot.worker import process, run_worker, safe_rel

from test_index import FakeSupabase

CONFIG = Path(__file__).resolve().parents[1] / "config"


class FakePortal(FakeSupabase):
    """Adds the website tables, downloads and the job queue."""

    def __init__(self):
        super().__init__()
        self.tables.update({"packages": {}, "package_files": [], "pages": []})
        self.blobs, self.history = {}, []

    def upload(self, key, data, content_type):
        super().upload(key, data, content_type)
        self.blobs[key] = data

    def download(self, key):
        return self.blobs[key]

    def update(self, table, match, values):
        for r in self.tables[table].values():
            if all(r.get(k) == v for k, v in match.items()):
                r.update(values)
                if table == "packages":
                    self.history.append(dict(values))

    def rpc(self, fn, **args):
        assert fn == "claim_package"
        for p in self.tables["packages"].values():
            if p["status"] == "queued":
                p.update(status="running", worker=args["worker_name"])
                return [dict(p)]
        return []

    def submit(self, folder, tract=TRACT, **extra):
        """What the website does: upload every file to the tract's originals folder, then queue it."""
        pid = str(uuid.uuid4())
        self.tables["packages"][pid] = {"id": pid, "tract_id": tract, "status": "queued", **extra}
        for p in sorted(Path(folder).rglob("*")):
            if p.is_file():
                rel = p.relative_to(folder).as_posix()
                key = object_key("tracts", tract, "originals", rel)
                self.blobs[key] = p.read_bytes()
                self.tables["package_files"].append({"package_id": pid, "rel_path": rel, "storage_path": key,
                                                     "bytes": p.stat().st_size})
        return pid


@pytest.fixture()
def setup(tmp_path):
    data = make_sample_tract(tmp_path / "data")
    return data / TRACT, DB(tmp_path / "runs.sqlite"), load_config(CONFIG), tmp_path


def test_worker_runs_a_submitted_package(setup):
    folder, db, cfg, tmp = setup
    sb = FakePortal()
    pid = sb.submit(folder, acreage=640, county="Glasscock")
    n = run_worker(sb, cfg, db, once=True, log=lambda *_: None, root=tmp / "work", out_dir=tmp / "out",
                   mock=True, notify_team=False)
    assert n == 1
    pkg = sb.tables["packages"][pid]
    assert pkg["status"] == "done", pkg.get("error") or pkg.get("problems")
    assert pkg["run_id"] in sb.tables["runs"] and pkg["progress_done"] == pkg["progress_total"] > 0
    assert "Done:" in pkg["progress_note"] and pkg["log"]
    # tracts.csv from the website form was used
    assert (tmp / "work" / pid / "tracts.csv").read_text().startswith("tract_id,acreage")
    # the browser's uploads were not sent again; only the reports were uploaded
    assert all("/reports/" in k for k in sb.objects)
    # readings were indexed while reading: a progress update per document, then the finished run
    notes = [h.get("progress_note", "") for h in sb.history]
    assert sum(1 for x in notes if x.startswith("Read ")) == pkg["progress_total"]
    docs = list(sb.tables["documents"].values())
    assert any(d.get("fields") and d.get("run_id") == pkg["run_id"] for d in docs)
    assert sb.tables["flags"] and sb.tables["parties"]


def test_worker_returns_a_package_with_problems(setup):
    folder, db, cfg, tmp = setup
    sb = FakePortal()
    empty = tmp / "empty"
    empty.mkdir()
    (empty / "notes.txt").write_text("no documents here")
    pid = sb.submit(empty, tract="EMPTY-1")
    status = process(sb, sb.rpc("claim_package", worker_name="t")[0], cfg, db, root=tmp / "work",
                     out_dir=tmp / "out", mock=True, notify_team=False, log=lambda *_: None)
    pkg = sb.tables["packages"][pid]
    assert status == "returned" and pkg["status"] == "returned"
    assert any("No documents" in p for p in pkg["problems"])


def test_worker_reports_failures(setup, monkeypatch):
    folder, db, cfg, tmp = setup
    sb = FakePortal()
    pid = sb.submit(folder)
    monkeypatch.setattr(sb, "download", lambda key: (_ for _ in ()).throw(RuntimeError("storage down")))
    status = process(sb, sb.rpc("claim_package", worker_name="t")[0], cfg, db, root=tmp / "work",
                     out_dir=tmp / "out", mock=True, log=lambda *_: None)
    assert status == "failed" and "storage down" in sb.tables["packages"][pid]["error"]


def test_unsafe_paths_refused():
    assert str(safe_rel("Deeds/DR 1.pdf")) == "Deeds/DR 1.pdf"
    for bad in ("../x.pdf", "/etc/passwd", "C:/x.pdf"):
        with pytest.raises(ValueError):
            safe_rel(bad)


def test_page_text_from_pdf(tmp_path):
    import pypdfium2 as pdfium
    pdf = pdfium.PdfDocument.new()
    pdf.new_page(612, 792)
    pdf.save(str(tmp_path / "blank.pdf"))
    assert page_texts(tmp_path / "blank.pdf") == [""]
    assert page_texts(tmp_path / "x.png") == []


def test_worker_saves_full_page_text(setup):
    folder, db, cfg, tmp = setup
    sb = FakePortal()
    pid = sb.submit(folder)
    run_worker(sb, cfg, db, once=True, log=lambda *_: None, root=tmp / "work", out_dir=tmp / "out",
               mock=True, notify_team=False)
    assert sb.tables["packages"][pid]["status"] == "done"
    pages = sb.tables["pages"]
    assert pages and all(p["text"] and p["page_no"] >= 1 and p["source"] for p in pages)
    # scans without a text layer were transcribed (mock model) while being read
    assert any(p["source"] == "model:mock" for p in pages)
    docs = {d["id"]: d for d in sb.tables["documents"].values()}
    texted = [d for d in docs.values() if (d.get("text_indexed_sha") or "").endswith(":run")]
    assert texted and all(d["id"] in {p["document_id"] for p in pages} for d in texted)
    # one row per page: nothing sent twice by the live indexer and the final index
    keys = [(p["document_id"], p["page_no"]) for p in pages]
    assert len(keys) == len(set(keys))


def test_transcriptions_are_cached(setup):
    from titlepilot.pagetext import document_page_text
    from titlepilot.pages import to_pages

    folder, db, cfg, tmp = setup

    class Counting:
        transcribe_model = "m"
        calls = 0

        def transcribe_page(self, png):
            Counting.calls += 1
            return "WARRANTY DEED"

    pdf = next(p for p in sorted(folder.rglob("*")) if p.suffix.lower() in (".pdf", ".png", ".tif", ".tiff"))
    pngs = to_pages(pdf, tmp / "pg")
    first = document_page_text(pdf, pngs, Counting(), db, "abc")
    again = document_page_text(pdf, pngs, Counting(), db, "abc")
    assert first == again and Counting.calls == len(pngs)
    assert all(p["source"] == "model:m" for p in first)


def test_compare_transcribe(setup):
    from openpyxl import load_workbook
    from titlepilot.compare_transcribe import compare

    folder, db, cfg, tmp = setup
    out, totals, scanned, tried = compare(folder, ["claude-sonnet-5-5", "claude-haiku-5-5"], db, tmp / "out",
                                          pages=3, mock=True, log=lambda *_: None)
    assert scanned >= tried > 0 and out.exists()
    wb = load_workbook(out)
    assert wb["Summary"]["A2"].value == "claude-sonnet-5-5" and wb["Pages"].max_row == tried + 1
