// Turning what an agent drops on the page into the tract folder the program runs on.

export type PickedFile = { file: File; rel: string };

// Same rule as safe_key() in src/titlepilot/supa.py, so the worker finds each file where it expects it.
export function safeKey(part: string): string {
  return part.replace(/[^A-Za-z0-9 _.\-(),&']/g, "_").trim() || "_";
}

export function objectKey(...parts: string[]): string {
  return parts
    .flatMap((p) => p.replace(/\\/g, "/").split("/"))
    .filter(Boolean)
    .map(safeKey)
    .join("/");
}

const JUNK = /(^|\/)(\.|~\$)|(^|\/)Thumbs\.db$|\.DS_Store$|desktop\.ini$/i;

export function isJunk(rel: string) {
  return JUNK.test(rel);
}

// Tract IDs become folder names and Storage folders: same characters the database allows.
export const TRACT_ID = /^[A-Za-z0-9][A-Za-z0-9 _.()&,'-]{0,99}$/;

async function readEntry(entry: FileSystemEntry, prefix: string, out: PickedFile[]): Promise<void> {
  if (entry.isFile) {
    const file = await new Promise<File>((ok, fail) => (entry as FileSystemFileEntry).file(ok, fail));
    out.push({ file, rel: prefix + entry.name });
  } else if (entry.isDirectory) {
    const reader = (entry as FileSystemDirectoryEntry).createReader();
    // readEntries returns at most 100 entries at a time: keep reading until it returns none.
    for (;;) {
      const batch = await new Promise<FileSystemEntry[]>((ok, fail) => reader.readEntries(ok, fail));
      if (!batch.length) break;
      for (const child of batch) await readEntry(child, prefix + entry.name + "/", out);
    }
  }
}

/** Files from a drop, with their paths inside any dropped folders. */
export async function filesFromDrop(items: DataTransferItemList): Promise<PickedFile[]> {
  const entries = Array.from(items)
    .map((i) => i.webkitGetAsEntry?.())
    .filter((e): e is FileSystemEntry => !!e);
  const out: PickedFile[] = [];
  for (const e of entries) await readEntry(e, "", out);
  return out;
}

/** Files from the folder or file picker. */
export function filesFromInput(list: FileList): PickedFile[] {
  return Array.from(list).map((file) => ({ file, rel: file.webkitRelativePath || file.name }));
}

/**
 * If everything sits in one top folder (the agent dropped the tract folder), take that folder off the paths
 * and offer its name as the tract ID.
 */
export function stripTopFolder(files: PickedFile[]): { files: PickedFile[]; top: string | null } {
  const tops = new Set(files.map((f) => (f.rel.includes("/") ? f.rel.split("/")[0] : "")));
  if (tops.size !== 1 || tops.has("")) return { files, top: null };
  const [top] = tops;
  return { files: files.map((f) => ({ ...f, rel: f.rel.slice(top.length + 1) })), top };
}

export async function sha256(file: File): Promise<string | null> {
  if (file.size > 300 * 1024 * 1024 || !crypto?.subtle) return null; // the worker fingerprints big files
  const buf = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");
}

export function size(bytes: number | null | undefined): string {
  if (!bytes) return "0 KB";
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
}
