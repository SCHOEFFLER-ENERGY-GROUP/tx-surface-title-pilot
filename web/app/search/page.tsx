"use client";
import { useState } from "react";
import { openFile } from "@/lib/open";
import { supabase } from "@/lib/supabase-browser";

type Mode = "owner" | "words" | "documents" | "ref";

const MODES: Record<Mode, { label: string; hint: string; fn: string; arg: string }> = {
  owner: { label: "Owner or party", hint: "Smith Ranch (finds name variations)", fn: "search_owner", arg: "q" },
  words: { label: "Page text", hint: "right of way Section 21", fn: "search_pages", arg: "q" },
  documents: { label: "What was read", hint: "pipeline easement, vendor's lien, Block 36", fn: "search_documents", arg: "q" },
  ref: { label: "Recording reference", hint: "1279/279 or Vol 1279 Pg 279", fn: "find_instrument", arg: "ref" },
};

type Row = Record<string, string | number | null>;

// ts_headline marks matches with **...**; show them highlighted without rendering any HTML from the page text.
function Snippet({ text }: { text: string }) {
  return <>{text.split("**").map((part, i) => (i % 2 ? <mark key={i}>{part}</mark> : <span key={i}>{part}</span>))}</>;
}

export default function Search() {
  const [mode, setMode] = useState<Mode>("owner");
  const [q, setQ] = useState("");
  const [tract, setTract] = useState("");
  const [rows, setRows] = useState<Row[] | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function run(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    setBusy(true);
    const m = MODES[mode];
    const args: Record<string, string | null> = { [m.arg]: q };
    if (mode === "words" || mode === "documents") args.tract = tract || null;
    const { data, error } = await supabase().rpc(m.fn, args);
    setBusy(false);
    if (error) return setError(error.message);
    setRows((data ?? []) as Row[]);
  }

  return (
    <>
      <h1>Search indexed tracts</h1>
      <form className="card" onSubmit={run}>
        <div className="row">
          {(Object.keys(MODES) as Mode[]).map((k) => (
            <label key={k} style={{ display: "flex", gap: 6, alignItems: "center", color: "inherit" }}>
              <input type="radio" style={{ width: "auto", margin: 0 }} checked={mode === k}
                onChange={() => { setMode(k); setRows(null); }} />
              {MODES[k].label}
            </label>
          ))}
        </div>
        <div className="row" style={{ marginTop: 12 }}>
          <input style={{ flex: 3 }} value={q} onChange={(e) => setQ(e.target.value)} placeholder={MODES[mode].hint} required />
          {(mode === "words" || mode === "documents") && (
            <input style={{ flex: 1 }} value={tract} onChange={(e) => setTract(e.target.value)} placeholder="Tract ID (optional)" />
          )}
          <button type="submit" disabled={busy}>Search</button>
        </div>
      </form>
      {error && <p className="error">{error}</p>}
      {rows && (
        <div className="card">
          {!rows.length ? <p className="muted">Nothing found.</p> : (
            <table>
              <thead>
                <tr>
                  <th>Tract</th><th>Instrument</th><th>Type</th>
                  <th>{mode === "owner" ? "Name" : mode === "words" ? "Page" : "Filed"}</th><th>File</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r, i) => (
                  <tr key={i}>
                    <td className="small">{r.tract_id}</td>
                    <td className="small">{r.instrument_id}</td>
                    <td className="small">{r.instrument_type}</td>
                    <td className="small">
                      {mode === "owner" ? <>{r.name} <span className="muted">({r.role})</span></>
                        : mode === "words" ? <>p. {r.page_no}: <Snippet text={String(r.snippet ?? "")} /></>
                        : r.filing_date}
                    </td>
                    <td className="small">
                      {r.storage_path ? (
                        <a href="#" onClick={async (e) => { e.preventDefault(); setError((await openFile(String(r.storage_path))) ?? ""); }}>
                          {r.file_name || "open"}
                        </a>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <p className="small muted">{rows.length} found</p>
        </div>
      )}
    </>
  );
}
