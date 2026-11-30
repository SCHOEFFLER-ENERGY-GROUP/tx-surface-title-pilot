export const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
export const SUPABASE_KEY =
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "";
export const BUCKET = process.env.NEXT_PUBLIC_SUPABASE_BUCKET || "title-packages";
export const MICROSOFT_LOGIN = process.env.NEXT_PUBLIC_MICROSOFT_LOGIN === "1";
