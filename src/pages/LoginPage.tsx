import { useState, type FormEvent } from 'react';
import { AlertCircle, KeyRound, Mail } from 'lucide-react';
import { isSupabaseConfigured, supabase } from '../lib/supabase';
import { OfflineBanner } from '../components/OfflineBanner';

export function LoginPage() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    const { error: signInError } = await supabase.auth.signInWithPassword({
      email: email.trim(),
      password,
    });
    setSubmitting(false);
    if (signInError) {
      setError(signInError.message);
    }
  };

  return (
    <div className="flex min-h-screen flex-col bg-slate-50">
      <OfflineBanner />
      <div className="flex flex-1 items-center justify-center p-4">
        <div className="w-full max-w-md overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-lg">
          {/* Brand top stripe */}
          <div className="h-2 w-full bg-gradient-to-r from-[#00A070] via-[#F0B010] to-[#1090D0]" />

          <div className="p-6 sm:p-8">
            <div className="mb-6 flex flex-col items-center text-center">
              <img
                src="/logo-emblem.png"
                alt="Lucky Billing"
                className="mb-2 h-20 w-auto object-contain"
              />
              <h1 className="text-2xl font-extrabold tracking-tight text-[#101020]">
                Lucky Billing
              </h1>
              <p className="mt-1 text-xs font-medium text-slate-600">
                Lucky Electric Vehicles &amp; Lucky Motors
              </p>
            </div>

            {!isSupabaseConfigured && (
              <div className="mb-4 rounded-xl border border-[#F0B010] bg-[#FEF7E0] p-3 text-xs text-[#101020]">
                <p className="font-bold">Supabase is not configured yet.</p>
                <p className="mt-1">
                  Copy <code className="font-mono">.env.example</code> to{' '}
                  <code className="font-mono">.env.local</code> and set{' '}
                  <code className="font-mono">VITE_SUPABASE_URL</code> and{' '}
                  <code className="font-mono">VITE_SUPABASE_ANON_KEY</code>.
                </p>
              </div>
            )}

            {error && (
              <div className="mb-4 flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{error}</span>
              </div>
            )}

            <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
              <div>
                <label className="mb-1 block text-xs font-bold uppercase tracking-wide text-slate-700">
                  Email
                </label>
                <div className="relative">
                  <Mail className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-slate-400" />
                  <input
                    type="email"
                    required
                    autoComplete="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="name@example.com"
                    className="w-full rounded-xl border border-slate-300 bg-white py-2.5 pr-3 pl-9 text-sm text-[#101020] focus:border-[#00A070] focus:ring-2 focus:ring-[#00A070]/20 focus:outline-none"
                  />
                </div>
              </div>

              <div>
                <label className="mb-1 block text-xs font-bold uppercase tracking-wide text-slate-700">
                  Password
                </label>
                <div className="relative">
                  <KeyRound className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-slate-400" />
                  <input
                    type="password"
                    required
                    autoComplete="current-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Enter password"
                    className="w-full rounded-xl border border-slate-300 bg-white py-2.5 pr-3 pl-9 text-sm text-[#101020] focus:border-[#00A070] focus:ring-2 focus:ring-[#00A070]/20 focus:outline-none"
                  />
                </div>
              </div>

              <button
                type="submit"
                disabled={submitting || !isSupabaseConfigured}
                className="w-full rounded-xl bg-[#00A070] py-3 text-sm font-bold text-white shadow-sm transition-colors hover:bg-[#007050] disabled:opacity-60"
              >
                {submitting ? 'Signing in…' : 'Sign In'}
              </button>
            </form>

            <p className="mt-5 text-center text-xs text-slate-500">
              Accounts are created by the admin. Contact the admin if you need access.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
