// Vercel's Supabase integration names the key NEXT_PUBLIC_SUPABASE_ANON_KEY; either name works.
// NEXT_PUBLIC_ values are baked in when Vercel builds, so after adding or changing one, redeploy.
export const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL || "";
export const SUPABASE_KEY =
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || "";
export const BUCKET = process.env.NEXT_PUBLIC_SUPABASE_BUCKET || "title-packages";
export const MICROSOFT_LOGIN = process.env.NEXT_PUBLIC_MICROSOFT_LOGIN === "1";

/** What is missing from the website's settings, in words for a person ("" when nothing is). */
export function missingSettings(): string {
  const missing: string[] = [];
  if (!SUPABASE_URL) missing.push("NEXT_PUBLIC_SUPABASE_URL");
  if (!SUPABASE_KEY) missing.push("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY (or NEXT_PUBLIC_SUPABASE_ANON_KEY)");
  return missing.join(", ");
}
