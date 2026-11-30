import Link from "next/link";
import { size } from "@/lib/files";
import { serverSupabase } from "@/lib/supabase-server";
import { STATUS_LABEL, when, type Package } from "@/lib/types";

export const dynamic = "force-dynamic";

export default async function Packages() {
  const sb = await serverSupabase();
  const { data: role } = await sb.rpc("my_role");
  const { data, error } = await sb
    .from("packages")
    .select("*")
    .neq("status", "cancelled")
    .order("created_at", { ascending: false })
    .limit(200);
  const packages = (data ?? []) as Package[];
  return (
    <>
      <div className="row" style={{ justifyContent: "space-between" }}>
        <h1>{role === "agent" ? "Your tract packages" : "All tract packages"}</h1>
        <Link className="button" href="/upload">Upload a tract</Link>
      </div>
      {error && <p className="error">{error.message}</p>}
      {!packages.length ? (
        <div className="card">
          No packages yet. <Link href="/upload">Upload a tract</Link>: drop the whole tract folder (runsheet,
          instruments, tax printouts) and submit it.
        </div>
      ) : (
        <div className="card">
          <table>
            <thead>
              <tr>
                <th>Tract</th><th>County</th><th>Files</th><th>Status</th><th>Progress</th><th>Uploaded</th>
              </tr>
            </thead>
            <tbody>
              {packages.map((p) => (
                <tr key={p.id}>
                  <td><Link href={`/packages/${p.id}`}>{p.tract_id}</Link></td>
                  <td>{p.county}</td>
                  <td>{p.file_count} ({size(p.total_bytes)})</td>
                  <td><span className={`badge ${p.status}`}>{STATUS_LABEL[p.status]}</span></td>
                  <td className="small muted">
                    {p.status === "running" && p.progress_total
                      ? `${p.progress_done ?? 0} of ${p.progress_total} documents`
                      : p.progress_note}
                  </td>
                  <td className="small">{when(p.created_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
