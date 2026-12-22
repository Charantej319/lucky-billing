import { Link, NavLink, Outlet, useLocation } from 'react-router-dom';
import {
  BarChart3,
  Building2,
  FileText,
  LogOut,
  PlusCircle,
  ShieldCheck,
  Users,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { BrandLogo } from './BrandLogo';
import { OfflineBanner } from './OfflineBanner';

export function AppShell() {
  const { profile, companies, activeCompany, setActiveCompanyId, isAdmin, signOut } = useAuth();
  const location = useLocation();

  const isLEV = activeCompany?.invoice_prefix === 'LEV-';
  const accentBorder = isLEV ? 'border-[#00A070]' : 'border-[#1090D0]';
  const accentBadge = isLEV
    ? 'bg-[#E6F6F0] text-[#007050] border-[#00A070]/30'
    : 'bg-[#E6F4FC] text-[#006AA8] border-[#1090D0]/30';

  const navLinkClass = ({ isActive }: { isActive: boolean }) =>
    `flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-semibold transition-colors lg:text-sm ${
      isActive
        ? 'bg-[#00A070] text-white shadow-xs'
        : 'text-[#101020]/80 hover:bg-slate-100 hover:text-[#101020]'
    }`;

  const mobileCols = isAdmin ? 'grid-cols-5' : 'grid-cols-4';

  return (
    <div className="flex min-h-screen flex-col bg-slate-50">
      <OfflineBanner />

      <header className={`no-print sticky top-0 z-40 border-b-2 bg-white shadow-xs ${accentBorder}`}>
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-2 px-3 py-2 sm:px-6">
          <Link to="/" className="flex min-w-0 items-center gap-2">
            {activeCompany && (
              <BrandLogo mode={activeCompany.logo_mode} companyName={activeCompany.name} size="sm" />
            )}
            <div className="min-w-0">
              <div className="truncate text-sm font-extrabold leading-tight text-[#101020]">
                {activeCompany?.name ?? 'Lucky Billing'}
              </div>
              <div className="flex items-center gap-1 text-[10px] font-medium text-slate-600">
                <span className={`inline-flex rounded border px-1 font-bold ${accentBadge}`}>
                  {activeCompany?.invoice_prefix}
                </span>
                <span className="hidden truncate sm:inline">GSTIN: {activeCompany?.gstin}</span>
              </div>
            </div>
          </Link>

          <nav className="hidden items-center gap-1 md:flex">
            <NavLink to="/" end className={navLinkClass}><FileText className="h-4 w-4" />Bills</NavLink>
            <NavLink to="/bills/new" className={navLinkClass}><PlusCircle className="h-4 w-4" />New</NavLink>
            <NavLink to="/dashboard" className={navLinkClass}><BarChart3 className="h-4 w-4" />Dashboard</NavLink>
            <NavLink to="/customers" className={navLinkClass}><Users className="h-4 w-4" />Customers</NavLink>
            {isAdmin && (
              <NavLink to="/admin" className={navLinkClass}><ShieldCheck className="h-4 w-4" />Admin</NavLink>
            )}
          </nav>

          <div className="flex shrink-0 items-center gap-1.5">
            {companies.length > 1 && (
              <div className="relative flex items-center">
                <Building2 className="pointer-events-none absolute left-2 h-3.5 w-3.5 text-[#006AA8]" />
                <select
                  aria-label="Switch active company"
                  value={activeCompany?.id ?? ''}
                  onChange={(e) => setActiveCompanyId(e.target.value)}
                  className="max-w-[120px] rounded-lg border border-slate-300 bg-white py-1.5 pr-1.5 pl-6 text-[11px] font-bold sm:max-w-none sm:text-xs"
                >
                  {companies.map((c) => (
                    <option key={c.id} value={c.id}>{c.invoice_prefix} {c.city}</option>
                  ))}
                </select>
              </div>
            )}
            <button
              type="button"
              onClick={() => void signOut()}
              title={`Sign out (${profile?.email ?? ''})`}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100"
            >
              <LogOut className="h-4 w-4" />
            </button>
          </div>
        </div>

        {activeCompany && !location.pathname.startsWith('/admin') && !location.pathname.startsWith('/dashboard') && (
          <div className={`px-3 py-1 text-center text-[11px] font-semibold ${isLEV ? 'bg-[#E6F6F0] text-[#007050]' : 'bg-[#E6F4FC] text-[#006AA8]'}`}>
            Billing as <strong>{activeCompany.name}</strong> ({activeCompany.city}) · Prefix <strong>{activeCompany.invoice_prefix}</strong>
          </div>
        )}
      </header>

      <main className="mx-auto w-full max-w-6xl flex-1 px-3 pt-4 pb-24 sm:px-6 md:pb-8">
        <Outlet />
      </main>

      <nav className="no-print fixed right-0 bottom-0 left-0 z-40 border-t border-slate-200 bg-white/95 backdrop-blur md:hidden">
        <div className={`grid ${mobileCols}`}>
          <NavLink to="/" end className={({ isActive }) => `flex flex-col items-center gap-0.5 py-2 text-[10px] font-semibold ${isActive ? 'text-[#007050]' : 'text-slate-600'}`}>
            <FileText className="h-5 w-5" /><span>Bills</span>
          </NavLink>
          <NavLink to="/bills/new" className={({ isActive }) => `flex flex-col items-center gap-0.5 py-2 text-[10px] font-semibold ${isActive ? 'text-[#007050]' : 'text-slate-600'}`}>
            <PlusCircle className="h-5 w-5" /><span>New</span>
          </NavLink>
          <NavLink to="/dashboard" className={({ isActive }) => `flex flex-col items-center gap-0.5 py-2 text-[10px] font-semibold ${isActive ? 'text-[#007050]' : 'text-slate-600'}`}>
            <BarChart3 className="h-5 w-5" /><span>Sales</span>
          </NavLink>
          <NavLink to="/customers" className={({ isActive }) => `flex flex-col items-center gap-0.5 py-2 text-[10px] font-semibold ${isActive ? 'text-[#007050]' : 'text-slate-600'}`}>
            <Users className="h-5 w-5" /><span>People</span>
          </NavLink>
          {isAdmin && (
            <NavLink to="/admin" className={({ isActive }) => `flex flex-col items-center gap-0.5 py-2 text-[10px] font-semibold ${isActive ? 'text-[#007050]' : 'text-slate-600'}`}>
              <ShieldCheck className="h-5 w-5" /><span>Admin</span>
            </NavLink>
          )}
        </div>
      </nav>
    </div>
  );
}
