export type Package = {
  id: string;
  tract_id: string;
  project: string | null;
  county: string | null;
  acreage: number | null;
  legal_description: string | null;
  notes: string | null;
  uploaded_by: string;
  status: "uploading" | "queued" | "running" | "done" | "returned" | "failed" | "cancelled";
  file_count: number;
  total_bytes: number;
  progress_done: number | null;
  progress_total: number | null;
  progress_note: string | null;
  worker: string | null;
  run_id: string | null;
  problems: string[] | null;
  error: string | null;
  log: string | null;
  created_at: string;
  submitted_at: string | null;
  started_at: string | null;
  finished_at: string | null;
};

export const STATUS_LABEL: Record<Package["status"], string> = {
  uploading: "Uploading",
  queued: "Waiting to be read",
  running: "Being read",
  done: "Ready for review",
  returned: "Sent back",
  failed: "Failed",
  cancelled: "Cancelled",
};

export function when(iso: string | null | undefined) {
  return iso ? new Date(iso).toLocaleString() : "";
}
