// Vercel's Supabase integration names the key NEXT_PUBLIC_SUPABASE_ANON_KEY; either name works.
// NEXT_PUBLIC_ values are baked in when Vercel builds, so after adding or changing one, redeploy.
// Forgive what pasting into Vercel tends to add: spaces, quotes, a trailing slash or /rest/v1.
function cleanUrl(raw: string | undefined): string {
  return (raw ?? "")
    .trim()
    .replace(/^["']|["']$/g, "")
    .trim()
    .replace(/\/rest\/v1\/?$/, "")
    .replace(/\/+$/, "");
}
function cleanKey(raw: string | undefined): string {
  return (raw ?? "").trim().replace(/^["']|["']$/g, "").trim();
}

export const SUPABASE_URL = cleanUrl(process.env.NEXT_PUBLIC_SUPABASE_URL);
export const SUPABASE_KEY =
  cleanKey(process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY) || cleanKey(process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY);
export const BUCKET = process.env.NEXT_PUBLIC_SUPABASE_BUCKET || "title-packages";
export const MICROSOFT_LOGIN = process.env.NEXT_PUBLIC_MICROSOFT_LOGIN === "1";

/** What is missing from the website's settings, in words for a person ("" when nothing is). */
export function missingSettings(): string {
  const missing: string[] = [];
  if (!SUPABASE_URL) missing.push("NEXT_PUBLIC_SUPABASE_URL");
  else if (!/^https?:\/\/[^\s/]+$/.test(SUPABASE_URL))
    missing.push(`NEXT_PUBLIC_SUPABASE_URL (not a web address (it should look like https://abcd.supabase.co))`);
  if (!SUPABASE_KEY) missing.push("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY (or NEXT_PUBLIC_SUPABASE_ANON_KEY)");
  return missing.join(", ");
}
