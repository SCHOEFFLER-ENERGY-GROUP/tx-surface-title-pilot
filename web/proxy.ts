// Every page needs a signed-in user, except the sign-in page and the link it emails.
import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { SUPABASE_KEY, SUPABASE_URL, missingSettings } from "./lib/env";

const OPEN = ["/login", "/auth/callback"];

function problem(text: string) {
  return new NextResponse(`The website is not set up yet.\n\n${text}\n`, {
    status: 500,
    headers: { "content-type": "text/plain; charset=utf-8" },
  });
}

export async function proxy(request: NextRequest) {
  const missing = missingSettings();
  if (missing) {
    return problem(
      `Missing or wrong in Vercel > Project > Settings > Environment Variables (Production): ${missing}.\n` +
        "Add them from Supabase > Project Settings > API Keys, then Deployments > Redeploy.",
    );
  }
  try {
    return await guard(request);
  } catch (err) {
    console.error("proxy failed", err);
    return problem(`Signing in failed: ${err instanceof Error ? err.message : String(err)}`);
  }
}

async function guard(request: NextRequest) {
  let response = NextResponse.next({ request });
  const sb = createServerClient(SUPABASE_URL, SUPABASE_KEY, {
    cookies: {
      getAll: () => request.cookies.getAll(),
      setAll: (list) => {
        list.forEach(({ name, value }) => request.cookies.set(name, value));
        response = NextResponse.next({ request });
        list.forEach(({ name, value, options }) => response.cookies.set(name, value, options));
      },
    },
  });
  const {
    data: { user },
  } = await sb.auth.getUser();
  const path = request.nextUrl.pathname;
  if (!user && !OPEN.some((p) => path.startsWith(p))) {
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    url.search = path === "/" ? "" : `?next=${encodeURIComponent(path)}`;
    return NextResponse.redirect(url);
  }
  return response;
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
