"use client";
import { useRef, useState } from "react";
import { filesFromDrop, filesFromInput, isJunk, size, stripTopFolder, type PickedFile } from "@/lib/files";
import type { FileState } from "@/lib/upload";

/** Drop zone plus the list of picked files and their upload state. */
export function FilePicker(props: {
  files: FileState[];
  setFiles: (f: (cur: FileState[]) => FileState[]) => void;
  busy: boolean;
  onTopFolder?: (name: string) => void;
}) {
  const { files, setFiles, busy } = props;
  const [over, setOver] = useState(false);
  const folderInput = useRef<HTMLInputElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  function add(picked: PickedFile[]) {
    const { files: stripped, top } = stripTopFolder(picked.filter((f) => !isJunk(f.rel)));
    if (top) props.onTopFolder?.(top);
    setFiles((cur) => {
      const byPath = new Map(cur.map((f) => [f.rel, f]));
      stripped.forEach((f) => byPath.set(f.rel, { ...f, state: "waiting" }));
      return Array.from(byPath.values()).sort((a, b) => a.rel.localeCompare(b.rel));
    });
  }

  const total = files.reduce((n, f) => n + f.file.size, 0);
  const done = files.filter((f) => f.state === "done").length;
  const failed = files.filter((f) => f.state === "failed").length;

  return (
    <>
      <div
        className={`drop ${over ? "over" : ""}`}
        onDragOver={(e) => { e.preventDefault(); setOver(true); }}
        onDragLeave={() => setOver(false)}
        onDrop={async (e) => { e.preventDefault(); setOver(false); add(await filesFromDrop(e.dataTransfer.items)); }}
      >
        <p><strong>Drop the tract folder here</strong> (or its files): runsheets, instruments, tax and CAD
          printouts, intake form, names checklist. Subfolders are kept.</p>
        <div className="row" style={{ justifyContent: "center" }}>
          <button type="button" className="secondary" disabled={busy} onClick={() => folderInput.current?.click()}>Choose folder</button>
          <button type="button" className="secondary" disabled={busy} onClick={() => fileInput.current?.click()}>Choose files</button>
        </div>
        <input ref={folderInput} type="file" hidden multiple
          {...({ webkitdirectory: "", directory: "" } as Record<string, string>)}
          onChange={(e) => { if (e.target.files) add(filesFromInput(e.target.files)); e.target.value = ""; }} />
        <input ref={fileInput} type="file" hidden multiple
          onChange={(e) => { if (e.target.files) add(filesFromInput(e.target.files)); e.target.value = ""; }} />
      </div>

      {files.length > 0 && (
        <div className="card" style={{ marginTop: 16 }}>
          <div className="row" style={{ justifyContent: "space-between" }}>
            <strong>{files.length} files, {size(total)}</strong>
            <span className="muted small">{done || failed ? `${done} uploaded${failed ? `, ${failed} failed` : ""}` : ""}</span>
          </div>
          {busy && <div className="bar" style={{ margin: "8px 0" }}><div style={{ width: `${(100 * done) / files.length}%` }} /></div>}
          <table>
            <tbody>
              {files.map((f) => (
                <tr key={f.rel}>
                  <td>{f.rel}</td>
                  <td className="small muted">{size(f.file.size)}</td>
                  <td className="small">
                    {f.state === "failed" ? <span className="error">{f.error}</span> : f.state === "waiting" ? "" : f.state}
                  </td>
                  <td>{!busy && f.state !== "done" && (
                    <button type="button" className="secondary small"
                      onClick={() => setFiles((cur) => cur.filter((x) => x.rel !== f.rel))}>Remove</button>
                  )}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
