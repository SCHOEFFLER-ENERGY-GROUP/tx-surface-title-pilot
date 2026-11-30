import type { Metadata } from "next";
import Link from "next/link";
import { serverSupabase } from "@/lib/supabase-server";
import "./globals.css";

export const metadata: Metadata = { title: "Surface Title Uploads" };

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const sb = await serverSupabase();
  const {
    data: { user },
  } = await sb.auth.getUser();
  return (
    <html lang="en">
      <body>
        <header className="top">
          <Link href="/" className="brand">Surface Title</Link>
          {user && (
            <>
              <nav>
                <Link href="/">Packages</Link>
                <Link href="/upload">Upload a tract</Link>
                <Link href="/search">Search</Link>
              </nav>
              <span className="who">{user.email}</span>
              <form action="/auth/signout" method="post">
                <button className="secondary" type="submit">Sign out</button>
              </form>
            </>
          )}
        </header>
        <main>{children}</main>
      </body>
    </html>
  );
}
