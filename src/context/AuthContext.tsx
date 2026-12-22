import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import type { Session } from '@supabase/supabase-js';
import { isSupabaseConfigured, supabase } from '../lib/supabase';
import type { Company, Profile } from '../types/database';

const ACTIVE_COMPANY_KEY = 'lucky_billing_active_company_id';

interface AuthContextValue {
  session: Session | null;
  profile: Profile | null;
  companies: Company[];
  activeCompany: Company | null;
  setActiveCompanyId: (companyId: string) => void;
  isAdmin: boolean;
  loading: boolean;
  refreshAccount: () => Promise<void>;
  signOut: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [companies, setCompanies] = useState<Company[]>([]);
  const [activeCompanyId, setActiveCompanyIdState] = useState<string | null>(() => {
    try {
      return localStorage.getItem(ACTIVE_COMPANY_KEY);
    } catch {
      return null;
    }
  });
  const [loading, setLoading] = useState(true);

  const loadAccountData = useCallback(async (userId: string) => {
    const [profileRes, companiesRes] = await Promise.all([
      supabase.from('profiles').select('*').eq('id', userId).maybeSingle(),
      supabase.from('companies').select('*').order('invoice_prefix', { ascending: true }),
    ]);

    if (profileRes.error) {
      console.error('Failed to load profile:', profileRes.error.message);
    }
    if (companiesRes.error) {
      console.error('Failed to load companies:', companiesRes.error.message);
    }

    const loadedProfile = (profileRes.data as Profile | null) ?? null;
    const loadedCompanies = (companiesRes.data as Company[] | null) ?? [];

    setProfile(loadedProfile);
    setCompanies(loadedCompanies);

    setActiveCompanyIdState((prev) => {
      if (prev && loadedCompanies.some((c) => c.id === prev)) {
        return prev;
      }
      const next = loadedCompanies[0]?.id ?? null;
      try {
        if (next) localStorage.setItem(ACTIVE_COMPANY_KEY, next);
        else localStorage.removeItem(ACTIVE_COMPANY_KEY);
      } catch {
        // ignore storage errors
      }
      return next;
    });
  }, []);

  const refreshAccount = useCallback(async () => {
    if (!session?.user?.id || !isSupabaseConfigured) return;
    await loadAccountData(session.user.id);
  }, [session?.user?.id, loadAccountData]);

  useEffect(() => {
    if (!isSupabaseConfigured) {
      setLoading(false);
      return;
    }

    let mounted = true;
    supabase.auth.getSession().then(async ({ data }) => {
      if (!mounted) return;
      setSession(data.session);
      if (data.session?.user?.id) {
        await loadAccountData(data.session.user.id);
      }
      if (mounted) setLoading(false);
    });

    const { data: sub } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      if (!mounted) return;
      setSession(nextSession);
      if (nextSession?.user?.id) {
        setLoading(true);
        loadAccountData(nextSession.user.id).finally(() => {
          if (mounted) setLoading(false);
        });
      } else {
        setProfile(null);
        setCompanies([]);
        setLoading(false);
      }
    });

    return () => {
      mounted = false;
      sub.subscription.unsubscribe();
    };
  }, [loadAccountData]);

  const setActiveCompanyId = useCallback((companyId: string) => {
    setActiveCompanyIdState(companyId);
    try {
      localStorage.setItem(ACTIVE_COMPANY_KEY, companyId);
    } catch {
      // ignore storage errors
    }
  }, []);

  const signOut = useCallback(async () => {
    await supabase.auth.signOut();
    setProfile(null);
    setCompanies([]);
    setActiveCompanyIdState(null);
    try {
      localStorage.removeItem(ACTIVE_COMPANY_KEY);
    } catch {
      // ignore
    }
  }, []);

  const activeCompany = useMemo(
    () => companies.find((c) => c.id === activeCompanyId) ?? companies[0] ?? null,
    [companies, activeCompanyId],
  );

  const isAdmin = Boolean(profile?.is_active && profile?.role === 'admin');

  const value = useMemo<AuthContextValue>(
    () => ({
      session,
      profile,
      companies,
      activeCompany,
      setActiveCompanyId,
      isAdmin,
      loading,
      refreshAccount,
      signOut,
    }),
    [session, profile, companies, activeCompany, setActiveCompanyId, isAdmin, loading, refreshAccount, signOut],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}
