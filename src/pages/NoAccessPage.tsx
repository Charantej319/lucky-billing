import { LogOut, RefreshCw, ShieldAlert } from 'lucide-react';
import { useAuth } from '../context/AuthContext';

export function NoAccessPage() {
  const { profile, signOut, refreshAccount } = useAuth();

  const inactive = profile && !profile.is_active;

  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-50 p-4">
      <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 text-center shadow-md sm:p-8">
        <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-[#FEF7E0] text-[#101020]">
          <ShieldAlert className="h-6 w-6" />
        </div>
        <h1 className="text-xl font-extrabold text-[#101020]">
          {inactive ? 'Account Inactive' : 'No Company Assigned'}
        </h1>
        <p className="mt-2 text-sm text-slate-600">
          {inactive
            ? 'Your account has been deactivated. Please contact the admin.'
            : `Signed in as ${profile?.email ?? 'user'}, but you are not assigned to Lucky Electric Vehicles or Lucky Motors yet. Ask the admin to assign your company access.`}
        </p>

        <div className="mt-6 flex flex-col gap-2 sm:flex-row sm:justify-center">
          <button
            type="button"
            onClick={() => void refreshAccount()}
            className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-[#00A070] px-4 py-2.5 text-sm font-bold text-white hover:bg-[#007050]"
          >
            <RefreshCw className="h-4 w-4" />
            Check Again
          </button>
          <button
            type="button"
            onClick={() => void signOut()}
            className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-bold text-[#101020] hover:bg-slate-100"
          >
            <LogOut className="h-4 w-4" />
            Logout
          </button>
        </div>
      </div>
    </div>
  );
}
