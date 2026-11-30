"use client";
import { BUCKET } from "./env";
import { objectKey, sha256, type PickedFile } from "./files";
import { supabase } from "./supabase-browser";

export type FileState = PickedFile & { state: "waiting" | "uploading" | "done" | "failed"; error?: string };

/** Upload files into the package's tract folder, a few at a time. Returns how many failed. */
export async function uploadFiles(
  pkg: { id: string; tract_id: string },
  files: FileState[],
  mark: (rel: string, patch: Partial<FileState>) => void,
  parallel = 3,
): Promise<number> {
  const sb = supabase();
  const queue = files.filter((f) => f.state !== "done");
  let failed = 0;
  async function one(f: FileState) {
    mark(f.rel, { state: "uploading", error: undefined });
    const key = objectKey("tracts", pkg.tract_id, "originals", f.rel);
    const type = f.file.type || "application/octet-stream";
    const up = await sb.storage.from(BUCKET).upload(key, f.file, { upsert: true, contentType: type });
    if (up.error) {
      failed++;
      return mark(f.rel, { state: "failed", error: up.error.message });
    }
    const row = await sb.from("package_files").upsert(
      { package_id: pkg.id, rel_path: f.rel, storage_path: key, bytes: f.file.size, content_type: type,
        sha256: await sha256(f.file) },
      { onConflict: "package_id,rel_path" },
    );
    if (row.error) failed++;
    mark(f.rel, row.error ? { state: "failed", error: row.error.message } : { state: "done" });
  }
  await Promise.all(
    Array.from({ length: parallel }, async () => {
      for (let f = queue.shift(); f; f = queue.shift()) await one(f);
    }),
  );
  return failed;
}
