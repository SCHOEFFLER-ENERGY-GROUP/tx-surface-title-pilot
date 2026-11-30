"use client";
import { useState } from "react";
import { MICROSOFT_LOGIN } from "@/lib/env";
import { supabase } from "@/lib/supabase-browser";

export default function Login() {
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState(false);
  const [error, setError] = useState("");
  const next = typeof window === "undefined" ? "/" : new URLSearchParams(location.search).get("next") || "/";
  const redirectTo = () => `${location.origin}/auth/callback?next=${encodeURIComponent(next)}`;

  async function sendLink(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    const { error } = await supabase().auth.signInWithOtp({
      email,
      // Only people already added in Supabase > Authentication > Users can sign in.
      options: { emailRedirectTo: redirectTo(), shouldCreateUser: false },
    });
    if (error) setError(error.message);
    else setSent(true);
  }

  async function microsoft() {
    const { error } = await supabase().auth.signInWithOAuth({
      provider: "azure",
      options: { redirectTo: redirectTo(), scopes: "email" },
    });
    if (error) setError(error.message);
  }

  return (
    <div className="card" style={{ maxWidth: 420, margin: "48px auto" }}>
      <h1>Sign in</h1>
      {sent ? (
        <p>Check your email for a sign-in link. It works once, for an hour.</p>
      ) : (
        <form onSubmit={sendLink}>
          <label>
            Work email
            <input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} autoFocus />
          </label>
          <p>
            <button type="submit">Email me a sign-in link</button>
          </p>
        </form>
      )}
      {MICROSOFT_LOGIN && (
        <p>
          <button className="secondary" onClick={microsoft}>Sign in with Microsoft</button>
        </p>
      )}
      {error && <p className="error">{error}</p>}
    </div>
  );
}
