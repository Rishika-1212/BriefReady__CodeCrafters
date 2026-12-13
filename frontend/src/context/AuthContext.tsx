import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { User } from '@supabase/supabase-js';
import { supabase, isSupabaseConfigured } from '../lib/supabase';
import { setMockUser } from '../lib/mockFallback';
import { uid } from '../lib/utils';
import type { AppUser, Role } from '../types';

const LOCAL_KEY = 'briefready.localUser';
const PENDING_ROLE_KEY = 'briefready.pendingRole';
const VIEW_KEY = 'briefready.viewRole';

interface SignUpInput {
  email: string;
  password: string;
  name: string;
  role: Role;
}

interface AuthContextValue {
  user: AppUser | null;
  loading: boolean;
  viewRole: Role;
  setViewRole: (role: Role) => void;
  signInWithEmail: (email: string, password: string) => Promise<void>;
  signUpWithEmail: (input: SignUpInput) => Promise<{ needsConfirmation: boolean }>;
  signInWithGoogle: (role: Role) => Promise<void>;
  continueAsGuest: (role: Role) => Promise<{ usedLocalFallback: boolean }>;
  signOut: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

function readStored<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

export function mapUser(u: User): AppUser {
  const meta = (u.user_metadata ?? {}) as Record<string, unknown>;
  const stored = localStorage.getItem(PENDING_ROLE_KEY);
  const role: Role =
    meta.role === 'admin' || meta.role === 'freelancer' || meta.role === 'client'
      ? meta.role
      : stored === 'freelancer'
        ? 'freelancer'
        : 'client';
  const isGuest = Boolean(u.is_anonymous);
  const metaName = [meta.display_name, meta.full_name, meta.name].find((v): v is string => typeof v === 'string' && v.length > 0);
  const name = metaName ?? (isGuest ? `Guest ${u.id.slice(0, 4)}` : (u.email?.split('@')[0] ?? 'Member'));
  return { id: u.id, email: u.email ?? null, name, role, isGuest, isLocal: false };
}

function makeLocalUser(opts: { email?: string; name?: string; role: Role; guest: boolean }): AppUser {
  const user: AppUser = {
    id: `local-${uid('u').slice(2)}`,
    email: opts.email ?? null,
    name: opts.name ?? (opts.guest ? `Guest ${uid('g').slice(2, 6)}` : (opts.email?.split('@')[0] ?? 'Member')),
    role: opts.role,
    isGuest: opts.guest,
    isLocal: true,
  };
  localStorage.setItem(LOCAL_KEY, JSON.stringify(user));
  return user;
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<AppUser | null>(null);
  const [loading, setLoading] = useState(true);
  const [storedView, setStoredView] = useState<Role | null>(() => {
    const v = localStorage.getItem(VIEW_KEY);
    return v === 'client' || v === 'freelancer' || v === 'admin' ? v : null;
  });

  const resetView = useCallback(() => {
    localStorage.removeItem(VIEW_KEY);
    setStoredView(null);
  }, []);

  useEffect(() => {
    let alive = true;
    const local = readStored<AppUser>(LOCAL_KEY);

    if (!supabase) {
      setUser(local);
      setLoading(false);
      return;
    }

    const sb = supabase;
    void sb.auth.getSession().then(({ data }) => {
      if (!alive) return;
      setUser(data.session?.user ? mapUser(data.session.user) : null);
      setLoading(false);
    });

    const { data: sub } = sb.auth.onAuthStateChange((event, session) => {
      if (!alive) return;
      if (session?.user) {
        resetView();
        const mapped = mapUser(session.user);
        setUser(mapped);
        const meta = (session.user.user_metadata ?? {}) as Record<string, unknown>;
        if (event === 'SIGNED_IN' && !meta.role && localStorage.getItem(PENDING_ROLE_KEY)) {
          void sb.auth.updateUser({ data: { role: mapped.role } });
        }
      } else if (event === 'SIGNED_OUT') {
        resetView();
        setUser(null);
      }
    });
    return () => {
      alive = false;
      sub.subscription.unsubscribe();
    };
  }, []);

  const isLiveMode = Boolean(supabase) && !user?.isLocal;
  const viewRole: Role = isLiveMode ? (user?.role ?? 'client') : (storedView ?? user?.role ?? 'client');

  useEffect(() => {
    setMockUser(user ? { id: user.id, name: user.name } : null);
  }, [user]);

  const setViewRole = useCallback(
    (role: Role) => {
      if (isLiveMode) return;
      localStorage.setItem(VIEW_KEY, role);
      setStoredView(role);
    },
    [isLiveMode],
  );

  const signInWithEmail = useCallback(
    async (email: string, password: string) => {
      resetView();
      if (!supabase) {
        setUser(makeLocalUser({ email, role: (localStorage.getItem(PENDING_ROLE_KEY) as Role | null) ?? 'client', guest: false }));
        return;
      }
      const { error } = await supabase.auth.signInWithPassword({ email, password });
      if (error) throw new Error(error.message);
    },
    [resetView],
  );

  const signUpWithEmail = useCallback(
    async ({ email, password, name, role }: SignUpInput) => {
      resetView();
      localStorage.setItem(PENDING_ROLE_KEY, role);
      if (!supabase) {
        setUser(makeLocalUser({ email, name, role, guest: false }));
        return { needsConfirmation: false };
      }
      const { data, error } = await supabase.auth.signUp({ email, password, options: { data: { display_name: name, role } } });
      if (error) throw new Error(error.message);
      return { needsConfirmation: !data.session };
    },
    [resetView],
  );

  const signInWithGoogle = useCallback(async (role: Role) => {
    if (!supabase) throw new Error('Google sign-in needs Supabase. Add your keys to .env, or continue as a guest.');
    localStorage.setItem(PENDING_ROLE_KEY, role);
    const { error } = await supabase.auth.signInWithOAuth({ provider: 'google', options: { redirectTo: window.location.origin } });
    if (error) throw new Error(error.message);
  }, []);

  const continueAsGuest = useCallback(
    async (role: Role) => {
      resetView();
      localStorage.setItem(PENDING_ROLE_KEY, role);
      if (supabase) {
        const { data, error } = await supabase.auth.signInAnonymously({ options: { data: { role, display_name: 'Guest' } } });
        if (!error && data.user) return { usedLocalFallback: false };
      }
      setUser(makeLocalUser({ role, guest: true }));
      return { usedLocalFallback: true };
    },
    [resetView],
  );

  const signOut = useCallback(async () => {
    localStorage.removeItem(LOCAL_KEY);
    localStorage.removeItem(PENDING_ROLE_KEY);
    resetView();
    if (supabase) await supabase.auth.signOut();
    setUser(null);
  }, [resetView]);

  const value = useMemo<AuthContextValue>(
    () => ({ user, loading, viewRole, setViewRole, signInWithEmail, signUpWithEmail, signInWithGoogle, continueAsGuest, signOut }),
    [user, loading, viewRole, setViewRole, signInWithEmail, signUpWithEmail, signInWithGoogle, continueAsGuest, signOut],
  );
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside <AuthProvider>');
  return ctx;
}

export { isSupabaseConfigured };
