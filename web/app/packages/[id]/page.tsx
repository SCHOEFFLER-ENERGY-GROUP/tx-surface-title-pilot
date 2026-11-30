"use client";
import Link from "next/link";
import { use, useCallback, useEffect, useState } from "react";
import { FilePicker } from "@/components/FilePicker";
import { size } from "@/lib/files";
import { openFile } from "@/lib/open";
import { supabase } from "@/lib/supabase-browser";
import { STATUS_LABEL, when, type Package } from "@/lib/types";
import { uploadFiles, type FileState } from "@/lib/upload";

type Run = { run_id: string; flag_count: number | null; report_path: string | null; review_path: string | null; model: string | null };
type Flag = { id: number; rule_id: string; severity: string | null; instrument_id: string | null; message: string;
  what_to_do: string | null; status: string; reviewed_by: string | null };
type Doc = { instrument_id: string | null; instrument_type: string | null; filing_date: string | null; kind: string | null;
  file_name: string; storage_path: string; grantors: string[] | null; grantees: string[] | null };

export default function PackagePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const [pkg, setPkg] = useState<Package | null>(null);
  const [fileRows, setFileRows] = useState<{ rel_path: string; bytes: number | null }[]>([]);
  const [run, setRun] = useState<Run | null>(null);
  const [flags, setFlags] = useState<Flag[]>([]);
  const [docs, setDocs] = useState<Doc[]>([]);
  const [role, setRole] = useState("agent");
  const [error, setError] = useState("");
  const [adding, setAdding] = useState(false);
  const [files, setFiles] = useState<FileState[]>([]);
  const [busy, setBusy] = useState(false);
  const [showLog, setShowLog] = useState(false);

  const load = useCallback(async () => {
    const sb = supabase();
    const { data: p, error } = await sb.from("packages").select("*").eq("id", id).maybeSingle();
    if (error || !p) return setError(error?.message ?? "Package not found");
    setPkg(p as Package);
    const { data: f } = await sb.from("package_files").select("rel_path, bytes").eq("package_id", id).order("rel_path");
    setFileRows(f ?? []);
    const { data: d } = await sb.rpc("tract_documents", { tract: p.tract_id });
    setDocs((d ?? []) as Doc[]);
    if (p.run_id) {
      const { data: r } = await sb.from("runs").select("run_id, flag_count, report_path, review_path, model").eq("run_id", p.run_id).maybeSingle();
      setRun(r as Run | null);
      const { data: fl } = await sb.from("flags").select("*").eq("run_id", p.run_id).order("id");
      setFlags((fl ?? []) as Flag[]);
    }
  }, [id]);

  useEffect(() => {
    load();
    supabase().rpc("my_role").then(({ data }: { data: string | null }) => data && setRole(data));
    const sb = supabase();
    // Live progress while the worker reads the tract; a slow poll as a fallback.
    const channel = sb
      .channel(`package-${id}`)
      .on("postgres_changes", { event: "UPDATE", schema: "public", table: "packages", filter: `id=eq.${id}` },
        (msg: { new: Package }) => setPkg((cur) => ({ ...(cur ?? {}), ...msg.new }) as Package))
      .subscribe();
    const timer = setInterval(load, 20000);
    return () => { clearInterval(timer); sb.removeChannel(channel); };
  }, [id, load]);

  // When the run finishes, load its results.
  useEffect(() => {
    if (pkg?.status === "done" && pkg.run_id && run?.run_id !== pkg.run_id) load();
  }, [pkg?.status, pkg?.run_id, run?.run_id, load]);

  async function act(fn: "submit_package" | "cancel_package" | "reopen_package") {
    setError("");
    const { error } = await supabase().rpc(fn, { package: id });
    if (error) setError(error.message);
    await load();
  }

  async function addFiles() {
    if (!pkg) return;
    setBusy(true);
    setError("");
    if (pkg.status !== "uploading") {
      const { error } = await supabase().rpc("reopen_package", { package: id });
      if (error) { setBusy(false); return setError(error.message); }
    }
    const mark = (rel: string, patch: Partial<FileState>) =>
      setFiles((cur) => cur.map((f) => (f.rel === rel ? { ...f, ...patch } : f)));
    const failed = await uploadFiles(pkg, files, mark);
    if (failed) {
      setBusy(false);
      await load();
      return setError(`${failed} file(s) did not upload. Retry, or remove them, then submit.`);
    }
    await act("submit_package");
    setFiles([]);
    setAdding(false);
    setBusy(false);
  }

  async function review(flag: Flag, status: string) {
    const { error } = await supabase().rpc("review_flag", { flag: flag.id, new_status: status });
    if (error) return setError(error.message);
    setFlags((cur) => cur.map((f) => (f.id === flag.id ? { ...f, status } : f)));
  }

  if (!pkg) return <p className={error ? "error" : "muted"}>{error || "Loading..."}</p>;
  const pct = pkg.progress_total ? Math.round((100 * (pkg.progress_done ?? 0)) / pkg.progress_total) : 0;
  const staff = role === "landman" || role === "admin";
  const open = flags.filter((f) => f.status === "open").length;

  return (
    <>
      <p className="small"><Link href="/">All packages</Link></p>
      <div className="row" style={{ justifyContent: "space-between" }}>
        <h1>{pkg.tract_id}</h1>
        <span className={`badge ${pkg.status}`}>{STATUS_LABEL[pkg.status]}</span>
      </div>

      <div className="card">
        <div className="grid small">
          <div><span className="muted">County</span><br />{pkg.county || "-"}</div>
          <div><span className="muted">Acreage</span><br />{pkg.acreage ?? "-"}</div>
          <div><span className="muted">Files</span><br />{pkg.file_count} ({size(pkg.total_bytes)})</div>
          <div><span className="muted">Submitted</span><br />{when(pkg.submitted_at) || "not yet"}</div>
        </div>
        {pkg.notes && <p className="small"><span className="muted">Notes:</span> {pkg.notes}</p>}

        {(pkg.status === "queued" || pkg.status === "running") && (
          <div style={{ marginTop: 16 }}>
            <div className="row" style={{ justifyContent: "space-between" }}>
              <span>{pkg.progress_note || "Waiting for the reading computer to pick it up"}</span>
              {pkg.progress_total ? <span className="muted small">{pkg.progress_done ?? 0} of {pkg.progress_total} documents</span> : null}
            </div>
            <div className="bar" style={{ marginTop: 8 }}><div style={{ width: `${pct}%` }} /></div>
          </div>
        )}
        {pkg.status === "returned" && (
          <div style={{ marginTop: 16 }}>
            <strong>Sent back. Fix these, then add the files and submit again:</strong>
            <ul>{(pkg.problems ?? []).map((p, i) => <li key={i}>{p}</li>)}</ul>
          </div>
        )}
        {pkg.status === "failed" && <p className="error">Failed: {pkg.error}</p>}
        {pkg.status === "done" && <p>{pkg.progress_note}</p>}

        <div className="row" style={{ marginTop: 12 }}>
          {pkg.status === "uploading" && <button onClick={() => act("submit_package")}>Submit for reading</button>}
          {pkg.status !== "running" && pkg.status !== "queued" && pkg.status !== "cancelled" && (
            <button className="secondary" onClick={() => setAdding((a) => !a)}>Add or replace files</button>
          )}
          {["uploading", "queued", "returned", "failed"].includes(pkg.status) && (
            <button className="danger" onClick={() => act("cancel_package")}>Cancel package</button>
          )}
          {pkg.log && <button className="secondary" onClick={() => setShowLog((s) => !s)}>{showLog ? "Hide" : "Show"} log</button>}
        </div>
        {showLog && <pre className="log">{pkg.log}</pre>}
        {error && <p className="error">{error}</p>}
      </div>

      {adding && (
        <div className="card">
          <p className="small muted">Files with the same path replace the ones already uploaded. The tract is read again
            from the start when you submit.</p>
          <FilePicker files={files} setFiles={setFiles} busy={busy} />
          <p><button onClick={addFiles} disabled={busy || !files.length}>{busy ? "Uploading..." : "Upload and submit again"}</button></p>
        </div>
      )}

      {run && (
        <div className="card">
          <h2 style={{ marginTop: 0 }}>Results</h2>
          <div className="row">
            {run.report_path && <button onClick={async () => setError((await openFile(run.report_path!, true)) ?? "")}>Title report (.xlsx)</button>}
            {run.review_path && <button className="secondary" onClick={async () => setError((await openFile(run.review_path!, true)) ?? "")}>Review workbook</button>}
            <span className="muted small">{flags.length} flags{open ? `, ${open} open` : ""}</span>
          </div>
        </div>
      )}

      {flags.length > 0 && (
        <div className="card">
          <h2 style={{ marginTop: 0 }}>Flags</h2>
          <table>
            <thead><tr><th>Rule</th><th>Instrument</th><th>Flag</th><th>Status</th>{staff && <th></th>}</tr></thead>
            <tbody>
              {flags.map((f) => (
                <tr key={f.id}>
                  <td className="small">{f.rule_id}<br /><span className="muted">{f.severity}</span></td>
                  <td className="small">{f.instrument_id || "-"}</td>
                  <td>{f.message}{f.what_to_do && <div className="small muted">{f.what_to_do}</div>}</td>
                  <td className="small">{f.status}{f.reviewed_by && <div className="muted">{f.reviewed_by}</div>}</td>
                  {staff && (
                    <td className="small">
                      <select value={f.status} onChange={(e) => review(f, e.target.value)}>
                        <option value="open">open</option>
                        <option value="confirmed">confirmed</option>
                        <option value="dismissed">dismissed</option>
                        <option value="fixed">fixed</option>
                      </select>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className="card">
        <h2 style={{ marginTop: 0 }}>{docs.length ? "Documents on this tract" : "Files in this package"}</h2>
        {docs.length ? (
          <table>
            <thead><tr><th>Filed</th><th>Instrument</th><th>Type</th><th>Parties</th><th>File</th></tr></thead>
            <tbody>
              {docs.map((d) => (
                <tr key={d.storage_path}>
                  <td className="small">{d.filing_date || ""}</td>
                  <td className="small">{d.instrument_id || ""}</td>
                  <td className="small">{d.instrument_type || d.kind || ""}</td>
                  <td className="small">
                    {d.grantors?.length ? d.grantors.join("; ") : ""}
                    {d.grantees?.length ? <> &rarr; {d.grantees.join("; ")}</> : ""}
                  </td>
                  <td className="small"><a href="#" onClick={async (e) => { e.preventDefault(); setError((await openFile(d.storage_path)) ?? ""); }}>{d.file_name}</a></td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <table><tbody>{fileRows.map((f) => <tr key={f.rel_path}><td>{f.rel_path}</td><td className="small muted">{size(f.bytes)}</td></tr>)}</tbody></table>
        )}
      </div>
    </>
  );
}
