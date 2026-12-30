'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  ShieldCheck,
} from 'lucide-react';

interface Props {
  token: string;
}

type Status = 'checking' | 'ready' | 'invalid' | 'done';

function passwordIssue(password: string): string | null {
  if (password.length < 10) return 'Password must be at least 10 characters.';
  if (password.length > 128) return 'Password is too long.';
  return null;
}

export function ResetPasswordForm({ token: initialToken }: Props) {
  const [token, setToken] = useState(() => initialToken.trim());
  const [status, setStatus] = useState<Status>(initialToken.trim() ? 'checking' : 'invalid');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [mfaRequired, setMfaRequired] = useState(false);
  const [totpCode, setTotpCode] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (token || typeof window === 'undefined') return;
    const fromUrl = new URLSearchParams(window.location.search).get('token')?.trim() || '';
    if (fromUrl) {
      setToken(fromUrl);
      setStatus('checking');
    }
  }, [token]);

  const hasToken = useMemo(() => token.trim().length > 0, [token]);

  useEffect(() => {
    if (!hasToken) {
      setStatus('invalid');
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`/api/auth/reset-password?token=${encodeURIComponent(token)}`, {
          cache: 'no-store',
        });
        const data = (await res.json().catch(() => ({}))) as {
          valid?: boolean;
          mfaRequired?: boolean;
        };
        if (cancelled) return;
        setMfaRequired(Boolean(data.mfaRequired));
        setStatus(res.ok && data.valid ? 'ready' : 'invalid');
      } catch {
        if (!cancelled) setStatus('invalid');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [token, hasToken]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const issue = passwordIssue(password);
    if (issue) {
      setErr(issue);
      return;
    }
    if (password !== confirm) {
      setErr('Passwords do not match.');
      return;
    }
    if (mfaRequired && !totpCode.trim()) {
      setErr('Enter your 6-digit authenticator code or a recovery code.');
      return;
    }
    setBusy(true);
    setErr(null);
    try {
      const payload: { token: string; password: string; totpCode?: string } = {
        token,
        password,
      };
      if (totpCode.trim()) payload.totpCode = totpCode.trim();
      const res = await fetch('/api/auth/reset-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        ok?: boolean;
        mfaRequired?: boolean;
      };
      if (!res.ok || !data.ok) {
        if (data.mfaRequired) setMfaRequired(true);
        const msg = data.error || 'This reset link is invalid or has expired.';
        setErr(msg);
        if (res.status === 400 && /reset link|invalid|expired/i.test(msg) && !/password/i.test(msg)) {
          setStatus('invalid');
        }
        return;
      }
      setPassword('');
      setConfirm('');
      setTotpCode('');
      setStatus('done');
    } catch {
      setErr('Network error while resetting your password.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="h-full w-full overflow-y-auto bg-paper-50 dark:bg-ink-950 text-ink-900 dark:text-paper-100 flex flex-col">
      <div className="flex-1 flex flex-col justify-center px-6 py-10 sm:px-10">
        <div className="w-full max-w-sm mx-auto space-y-6 animate-dialog-in">
          <div className="flex items-center gap-2.5">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src="/logo-light.png"
              alt="Folio logo"
              className="w-9 h-9 object-contain dark:hidden"
            />
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src="/logo-dark.png"
              alt=""
              aria-hidden="true"
              className="hidden dark:block w-9 h-9 object-contain"
            />
            <span className="text-base font-semibold tracking-tight text-ink-950 dark:text-paper-50">
              Folio
            </span>
          </div>

          {status === 'checking' && (
            <div className="flex items-center gap-2 text-xs text-ink-500" role="status">
              <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
              <span>Checking your reset link…</span>
            </div>
          )}

          {status === 'invalid' && (
            <div className="space-y-4">
              <div className="space-y-1">
                <h1 className="text-xl font-semibold tracking-tight text-ink-950 dark:text-paper-50">
                  Reset link expired
                </h1>
                <p className="text-xs text-ink-600 dark:text-ink-400">
                  This password reset link is invalid, has already been used, or has expired. Request a new one from the sign-in screen.
                </p>
              </div>
              <div
                role="alert"
                className="p-2.5 r-control text-xs text-amber-800 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900 flex items-start gap-2"
              >
                <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" aria-hidden="true" />
                <span>Reset links expire 30 minutes after they are requested and can only be used once.</span>
              </div>
              <Link
                href="/"
                className="w-full h-10 px-4 r-control text-xs font-medium text-white inline-flex items-center justify-center gap-2 border border-white/25 dark:border-emerald-300/20 bg-gradient-to-b from-[#3a7363] via-accent-600 to-accent-700 hover:from-[#407e6d] hover:via-[#2a5448] hover:to-[#1e3f35] shadow-[0_8px_20px_-6px_rgba(47,93,80,0.55),0_1px_0_rgba(255,255,255,0.38)_inset,0_-1px_0_rgba(0,0,0,0.22)_inset] transition-all"
              >
                <ArrowLeft className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Back to sign in</span>
              </Link>
            </div>
          )}

          {status === 'done' && (
            <div className="space-y-4">
              <div className="space-y-1">
                <h1 className="text-xl font-semibold tracking-tight text-ink-950 dark:text-paper-50">
                  Password updated
                </h1>
                <p className="text-xs text-ink-600 dark:text-ink-400">
                  Your password has been changed and all existing sessions were signed out for your security.
                </p>
              </div>
              <div
                role="status"
                className="p-2.5 r-control text-xs text-accent-700 dark:text-emerald-300 bg-accent-50 dark:bg-accent-900/40 border border-accent-600/25 flex items-start gap-2"
              >
                <CheckCircle2 className="w-3.5 h-3.5 shrink-0 mt-0.5" aria-hidden="true" />
                <span>
                  {mfaRequired
                    ? 'Sign in with your new password and authenticator code to continue.'
                    : 'Sign in with your new password to continue.'}
                </span>
              </div>
              <Link
                href="/"
                className="w-full h-10 px-4 r-control text-xs font-medium text-white inline-flex items-center justify-center gap-2 border border-white/25 dark:border-emerald-300/20 bg-gradient-to-b from-[#3a7363] via-accent-600 to-accent-700 hover:from-[#407e6d] hover:via-[#2a5448] hover:to-[#1e3f35] shadow-[0_8px_20px_-6px_rgba(47,93,80,0.55),0_1px_0_rgba(255,255,255,0.38)_inset,0_-1px_0_rgba(0,0,0,0.22)_inset] transition-all"
              >
                <span>Sign in with new password</span>
              </Link>
            </div>
          )}

          {status === 'ready' && (
            <>
              <div className="space-y-1">
                <h1 className="text-xl font-semibold tracking-tight text-ink-950 dark:text-paper-50 inline-flex items-center gap-2">
                  <KeyRound className="w-5 h-5 text-accent-600 dark:text-emerald-300" aria-hidden="true" />
                  Choose a new password
                </h1>
                <p className="text-xs text-ink-600 dark:text-ink-400">
                  Enter a new password for your Folio account. Existing sessions will be signed out and you&apos;ll sign in fresh afterward.
                </p>
              </div>

              <form onSubmit={handleSubmit} className="space-y-4">
                <div className="space-y-1.5">
                  <label
                    htmlFor="folio-reset-password"
                    className="block text-[11px] font-medium text-ink-700 dark:text-paper-200"
                  >
                    New password
                  </label>
                  <div className="relative">
                    <input
                      id="folio-reset-password"
                      type={showPassword ? 'text' : 'password'}
                      required
                      minLength={10}
                      autoComplete="new-password"
                      value={password}
                      onChange={(e) => {
                        setPassword(e.target.value);
                        if (err) setErr(null);
                      }}
                      placeholder="At least 10 characters"
                      className="w-full h-10 pl-3 pr-9 r-control text-xs text-ink-900 dark:text-paper-50 placeholder:text-ink-500 dark:placeholder:text-ink-400 bg-paper-50/70 dark:bg-ink-950 border border-paper-300 dark:border-ink-700 focus:outline-none focus:border-accent-600 focus:ring-2 focus:ring-accent-600/15 transition-shadow"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((v) => !v)}
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-ink-500 hover:text-ink-800 dark:text-ink-400 dark:hover:text-paper-200 transition-colors"
                    >
                      {showPassword ? (
                        <EyeOff className="w-3.5 h-3.5" aria-hidden="true" />
                      ) : (
                        <Eye className="w-3.5 h-3.5" aria-hidden="true" />
                      )}
                    </button>
                  </div>
                </div>

                <div className="space-y-1.5">
                  <label
                    htmlFor="folio-reset-confirm"
                    className="block text-[11px] font-medium text-ink-700 dark:text-paper-200"
                  >
                    Confirm password
                  </label>
                  <input
                    id="folio-reset-confirm"
                    type={showPassword ? 'text' : 'password'}
                    required
                    minLength={10}
                    autoComplete="new-password"
                    value={confirm}
                    onChange={(e) => {
                      setConfirm(e.target.value);
                      if (err) setErr(null);
                    }}
                    placeholder="Re-enter your new password"
                    className="w-full h-10 px-3 r-control text-xs text-ink-900 dark:text-paper-50 placeholder:text-ink-500 dark:placeholder:text-ink-400 bg-paper-50/70 dark:bg-ink-950 border border-paper-300 dark:border-ink-700 focus:outline-none focus:border-accent-600 focus:ring-2 focus:ring-accent-600/15 transition-shadow"
                  />
                </div>

                {mfaRequired && (
                  <div className="space-y-1.5 pt-1">
                    <label
                      htmlFor="folio-reset-totp"
                      className="flex items-center gap-1.5 text-[11px] font-medium text-ink-700 dark:text-paper-200"
                    >
                      <ShieldCheck className="w-3.5 h-3.5 text-accent-600 dark:text-emerald-400" aria-hidden="true" />
                      <span>Two-factor authentication code</span>
                    </label>
                    <input
                      id="folio-reset-totp"
                      type="text"
                      required
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      value={totpCode}
                      onChange={(e) => {
                        setTotpCode(e.target.value);
                        if (err) setErr(null);
                      }}
                      placeholder="6-digit code or XXXX-XXXX recovery code"
                      className="w-full h-10 px-3 r-control font-mono tracking-wider placeholder:font-sans placeholder:tracking-normal text-xs text-ink-900 dark:text-paper-50 placeholder:text-ink-500 dark:placeholder:text-ink-400 bg-paper-50/70 dark:bg-ink-950 border border-accent-600/60 focus:outline-none focus:border-accent-600 focus:ring-2 focus:ring-accent-600/15 transition-shadow"
                    />
                    <p className="text-[10px] text-ink-500 dark:text-ink-400">
                      Two-factor authentication is enabled on this account. Confirm with your authenticator app or a recovery code.
                    </p>
                  </div>
                )}

                {err && (
                  <div
                    role="alert"
                    className="p-2.5 r-control text-xs text-red-700 dark:text-red-300 bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 flex items-start gap-2"
                  >
                    <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" aria-hidden="true" />
                    <span>{err}</span>
                  </div>
                )}

                <button
                  type="submit"
                  disabled={busy}
                  aria-busy={busy}
                  className="relative overflow-hidden w-full h-10 px-4 r-control text-xs font-medium text-white inline-flex items-center justify-center gap-2 border border-white/25 dark:border-emerald-300/20 bg-gradient-to-b from-[#3a7363] via-accent-600 to-accent-700 hover:from-[#407e6d] hover:via-[#2a5448] hover:to-[#1e3f35] shadow-[0_8px_20px_-6px_rgba(47,93,80,0.55),0_1px_0_rgba(255,255,255,0.38)_inset,0_-1px_0_rgba(0,0,0,0.22)_inset] active:scale-[0.99] disabled:opacity-60 transition-all"
                >
                  <span
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-0 bg-gradient-to-b from-white/25 via-white/5 to-transparent"
                  />
                  {busy && <Loader2 className="relative z-10 w-3.5 h-3.5 animate-spin" aria-hidden="true" />}
                  <span className="relative z-10">Save new password</span>
                </button>
              </form>

              <Link
                href="/"
                className="inline-flex items-center gap-1.5 text-[11px] font-medium text-ink-500 hover:text-ink-900 dark:text-ink-400 dark:hover:text-paper-100"
              >
                <ArrowLeft className="w-3 h-3" aria-hidden="true" />
                <span>Back to sign in</span>
              </Link>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
