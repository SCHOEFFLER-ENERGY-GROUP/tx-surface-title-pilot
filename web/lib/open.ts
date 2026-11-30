"use client";
import { BUCKET } from "./env";
import { supabase } from "./supabase-browser";

/** Open (or download) a file from Storage through a link that works for an hour. Returns an error, if any. */
export async function openFile(path: string, download = false): Promise<string | null> {
  const win = window.open("", "_blank");
  const { data, error } = await supabase()
    .storage.from(BUCKET)
    .createSignedUrl(path, 3600, download ? { download: true } : undefined);
  if (error || !data) {
    win?.close();
    return error?.message ?? "Could not open the file";
  }
  if (win) win.location.href = data.signedUrl;
  else window.location.href = data.signedUrl;
  return null;
}
