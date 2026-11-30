"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { FilePicker } from "@/components/FilePicker";
import { TRACT_ID } from "@/lib/files";
import { supabase } from "@/lib/supabase-browser";
import { uploadFiles, type FileState } from "@/lib/upload";

export default function Upload() {
  const router = useRouter();
  const [tract, setTract] = useState("");
  const [county, setCounty] = useState("");
  const [project, setProject] = useState("");
  const [acreage, setAcreage] = useState("");
  const [legal, setLegal] = useState("");
  const [notes, setNotes] = useState("");
  const [files, setFiles] = useState<FileState[]>([]);
  const [pkg, setPkg] = useState<{ id: string; tract_id: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const mark = (rel: string, patch: Partial<FileState>) =>
    setFiles((cur) => cur.map((f) => (f.rel === rel ? { ...f, ...patch } : f)));

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    if (!TRACT_ID.test(tract.trim())) {
      setError("Tract ID: letters, numbers, spaces and . _ - ( ) & , ' only, starting with a letter or number.");
      return;
    }
    if (!files.length) return setError("Drop the tract's files first.");
    setBusy(true);
    const sb = supabase();
    let current = pkg;
    if (!current) {
      const { data, error } = await sb
        .from("packages")
        .insert({
          tract_id: tract.trim(), county: county || null, project: project || null,
          acreage: acreage ? Number(acreage) : null, legal_description: legal || null, notes: notes || null,
        })
        .select("id, tract_id")
        .single();
      if (error || !data) {
        setBusy(false);
        return setError(error?.message ?? "Could not create the package");
      }
      current = data;
      setPkg(data);
    }
    const failed = await uploadFiles(current!, files, mark);
    if (failed) {
      setBusy(false);
      return setError(`${failed} file(s) did not upload. Press the button again to retry them, or remove them.`);
    }
    const { error: e2 } = await sb.rpc("submit_package", { package: current!.id });
    if (e2) {
      setBusy(false);
      return setError(`Uploaded, but not submitted: ${e2.message}`);
    }
    router.push(`/packages/${current!.id}`);
  }

  return (
    <form onSubmit={submit}>
      <h1>Upload a tract</h1>
      <div className="card">
        <div className="grid">
          <label>Tract ID *<input value={tract} onChange={(e) => setTract(e.target.value)} required disabled={!!pkg}
            placeholder="e.g. CCS.TX.SDY.0180" /></label>
          <label>County<input value={county} onChange={(e) => setCounty(e.target.value)} disabled={!!pkg} /></label>
          <label>Project<input value={project} onChange={(e) => setProject(e.target.value)} disabled={!!pkg} /></label>
          <label>Acreage<input value={acreage} onChange={(e) => setAcreage(e.target.value)} inputMode="decimal"
            disabled={!!pkg} placeholder="tells out-sales from whole-tract sales" /></label>
        </div>
        <label style={{ marginTop: 12 }}>Legal description
          <textarea rows={2} value={legal} onChange={(e) => setLegal(e.target.value)} disabled={!!pkg} /></label>
        <label style={{ marginTop: 12 }}>Notes for the reviewer
          <textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} disabled={!!pkg} /></label>
      </div>
      <FilePicker files={files} setFiles={setFiles} busy={busy}
        onTopFolder={(name) => !tract && TRACT_ID.test(name) && setTract(name)} />
      {error && <p className="error">{error}</p>}
      <p>
        <button type="submit" disabled={busy || !files.length}>{busy ? "Uploading..." : "Upload and submit"}</button>
      </p>
    </form>
  );
}
