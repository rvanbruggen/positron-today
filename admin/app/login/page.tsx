"use client";

import { useState, FormEvent } from "react";
import { useRouter } from "next/navigation";

export default function LoginPage() {
  const router = useRouter();
  const [password, setPassword] = useState("");
  const [error,    setError]    = useState<string | null>(null);
  const [loading,  setLoading]  = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/auth/login", {
        method:  "POST",
        headers: { "Content-Type": "application/json" },
        body:    JSON.stringify({ password }),
      });
      if (res.ok) {
        // Hard navigation ensures the cookie is sent on the next request
        window.location.href = "/";
        return;
      } else {
        const data = await res.json().catch(() => ({}));
        setError(data.error ?? "Incorrect password.");
      }
    } catch {
      setError("Network error — is the admin server running?");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="py-16 bg-white flex items-center justify-center p-4">
      <div className="w-full max-w-sm">
        {/* Logo / title */}
        <div className="text-center mb-8">
          <h1 className="text-3xl font-semibold text-ink">Positron Admin</h1>
          <p className="text-sm text-muted mt-1">Enter your admin key to continue</p>
        </div>

        <form onSubmit={submit} className="bg-white border border-rule p-7">
          <label className="block text-xs font-semibold text-soft mb-1.5">
            Admin key
          </label>
          <input
            type="password"
            autoFocus
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="Enter your admin secret"
            className="w-full border border-rule-strong px-3 py-2.5 text-sm focus:outline-none focus:border-ink font-mono mb-4"
          />

          {error && (
            <div className="bg-red-50 border border-red-200 text-red-700 text-sm px-3 py-2 mb-4">
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={loading || !password}
            className="w-full bg-ink hover:bg-ink-soft disabled:opacity-50 text-white font-semibold py-2.5 text-sm transition-colors"
          >
            {loading ? "Signing in…" : "Sign in →"}
          </button>
        </form>
      </div>
    </div>
  );
}
