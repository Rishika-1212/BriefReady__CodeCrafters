
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';

import type { User } from '@supabase/supabase-js';
import { supabase, isSupabaseConfigured } from '../lib/supabase';
import { resetMockData, setMockUser } from '../lib/mockFallback';
import { setGuestDemoMode } from '../lib/api';
import { uid } from '../lib/utils';
import type { AppUser, Role } from '../types';

const LOCAL_KEY = 'briefready.localUser';
const GUEST_KEY = 'briefready.guestSession';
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

// Read data from localStorage
function readStored<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

// Read guest data from sessionStorage
function readStoredFromSession<T>(key: string): T | null {
  try {
    const raw = sessionStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

// Convert Supabase user into application user
export function mapUser(u: User): AppUser {
  const meta = (u.user_metadata ?? {}) as Record<string, unknown>;
  const stored = localStorage.getItem(PENDING_ROLE_KEY);

  const role: Role =
    meta.role === 'freelancer' ||
    meta.role === 'client' ||
    meta.role === 'admin'
      ? meta.role
      : stored === 'freelancer'
        ? 'freelancer'
        : 'client';

  const isGuest = Boolean(u.is_anonymous);

  const metaName = [
    meta.display_name,
    meta.full_name,
    meta.name,
  ].find(
    (v): v is string =>
      typeof v === 'string' && v.length > 0
  );

  const name =
    metaName ??
    (isGuest
      ? `Guest ${u.id.slice(0, 4)}`
      : (u.email?.split('@')[0] ?? 'Member'));

  return {
    id: u.id,
    email: u.email ?? null,
    name,
    role,
    isGuest,
    isLocal: false,
  };
}

// Create a local user
function makeLocalUser(opts: {
  email?: string;
  name?: string;
  role: Role;
  guest: boolean;
}): AppUser {
  const user: AppUser = {
    id: `local-${uid('u').slice(2)}`,
    email: opts.email ?? null,
    name:
      opts.name ??
      (opts.guest
        ? `Guest ${uid('g').slice(2, 6)}`
        : (opts.email?.split('@')[0] ?? 'Member')),
    role: opts.role,
    isGuest: opts.guest,
    isLocal: true,
  };

  if (opts.guest) {
    sessionStorage.setItem(GUEST_KEY, JSON.stringify(user));
  } else {
    localStorage.setItem(LOCAL_KEY, JSON.stringify(user));
  }

  return user;
}

export function AuthProvider({
  children,
}: {
  children: ReactNode;
}) {
  const [user, setUser] = useState<AppUser | null>(null);
  const [loading, setLoading] = useState(true);

  // Restore previously selected view
  const [storedView, setStoredView] = useState<Role | null>(() => {
    const v = localStorage.getItem(VIEW_KEY);

    return v === 'client' ||
      v === 'freelancer' ||
      v === 'admin'
      ? v
      : null;
  });

  // Reset selected view
  const resetView = useCallback(() => {
    localStorage.removeItem(VIEW_KEY);
    setStoredView(null);
  }, []);

  // Restore user authentication
  useEffect(() => {
    let alive = true;

    const local = readStored<AppUser>(LOCAL_KEY);
    const guest = readStoredFromSession<AppUser>(GUEST_KEY);

    // Remove old permanently stored guest accounts
    if (local?.isGuest) {
      localStorage.removeItem(LOCAL_KEY);
    }

    if (guest) {
      setUser(guest);
    }

    if (!supabase) {
      if (!guest) setUser(local);
      setLoading(false);
      return;
    }

    const sb = supabase;

    void sb.auth.getSession().then(async ({ data }) => {
      if (!alive) return;

      if (data.session?.user?.is_anonymous) {
        await sb.auth.signOut();
        if (!alive) return;
        setUser(guest);
      } else {
        setUser(
          data.session?.user
            ? mapUser(data.session.user)
            : (guest ?? local)
        );
      }

      setLoading(false);
    });

    const { data: sub } = sb.auth.onAuthStateChange(
      (event, session) => {
        if (!alive) return;

        if (session?.user) {
          resetView();

          const mapped = mapUser(session.user);
          setUser(mapped);

          const meta = (session.user.user_metadata ?? {}) as Record<
            string,
            unknown
          >;

          if (
            event === 'SIGNED_IN' &&
            !meta.role &&
            localStorage.getItem(PENDING_ROLE_KEY)
          ) {
            void sb.auth.updateUser({
              data: { role: mapped.role },
            });
          }
        } else if (event === 'SIGNED_OUT') {
          resetView();

          setUser(
            readStoredFromSession<AppUser>(GUEST_KEY) ??
              readStored<AppUser>(LOCAL_KEY)
          );
        }
      }
    );

    return () => {
      alive = false;
      sub.subscription.unsubscribe();
    };
  }, [resetView]);

  // Determine whether the user is using live authentication
  const isLiveMode = Boolean(supabase) && !user?.isLocal;

  // Determine which dashboard should be displayed
  const viewRole: Role = isLiveMode
    ? (user?.role ?? 'client')
    : (storedView ?? user?.role ?? 'client');

  // Synchronize authentication with mock API
  useEffect(() => {
    setMockUser(
      user
        ? {
            id: user.id,
            name: user.name,
            isGuest: Boolean(user.isGuest),
          }
        : null
    );

    setGuestDemoMode(Boolean(user?.isGuest));
  }, [user]);

  // Switch between Client and Freelancer views
  const setViewRole = useCallback(
    (role: Role) => {
      if (isLiveMode) return;

      localStorage.setItem(VIEW_KEY, role);
      setStoredView(role);
    },
    [isLiveMode]
  );

  // Email login
  const signInWithEmail = useCallback(
    async (email: string, password: string) => {
      resetView();

      if (!supabase) {
        setUser(
          makeLocalUser({
            email,
            role:
              (localStorage.getItem(PENDING_ROLE_KEY) as Role | null) ??
              'client',
            guest: false,
          })
        );
        return;
      }

      const { error } = await supabase.auth.signInWithPassword({
        email,
        password,
      });

      if (error) throw new Error(error.message);
    },
    [resetView]
  );

  // Email registration
  const signUpWithEmail = useCallback(
    async ({ email, password, name, role }: SignUpInput) => {
      resetView();

      localStorage.setItem(PENDING_ROLE_KEY, role);

      if (!supabase) {
        setUser(
          makeLocalUser({
            email,
            name,
            role,
            guest: false,
          })
        );

        return { needsConfirmation: false };
      }

      const { data, error } = await supabase.auth.signUp({
        email,
        password,
        options: {
          data: {
            display_name: name,
            role,
          },
        },
      });

      if (error) throw new Error(error.message);

      return {
        needsConfirmation: !data.session,
      };
    },
    [resetView]
  );

  // Google login
  const signInWithGoogle = useCallback(
    async (role: Role) => {
      resetView();

      if (!supabase) {
        throw new Error(
          'Google sign-in needs Supabase. Add your keys to .env, or continue as a guest.'
        );
      }

      localStorage.setItem(PENDING_ROLE_KEY, role);

      const { error } = await supabase.auth.signInWithOAuth({
        provider: 'google',
        options: {
          redirectTo: window.location.origin,
        },
      });

      if (error) throw new Error(error.message);
    },
    [resetView]
  );

  // Continue as guest
  const continueAsGuest = useCallback(
    async (role: Role) => {
      resetView();

      localStorage.setItem(PENDING_ROLE_KEY, role);

      setUser(
        makeLocalUser({
          role,
          guest: true,
        })
      );

      return {
        usedLocalFallback: true,
      };
    },
    [resetView]
  );

  // Logout
  const signOut = useCallback(async () => {
    localStorage.removeItem(LOCAL_KEY);
    sessionStorage.removeItem(GUEST_KEY);
    localStorage.removeItem(PENDING_ROLE_KEY);

    resetView();

    if (user?.isGuest) {
      resetMockData();
    }

    if (supabase) {
      await supabase.auth.signOut();
    }

    setUser(null);
  }, [user, resetView]);

  // Share authentication data with the application
  const value = useMemo<AuthContextValue>(
    () => ({
      user,
      loading,
      viewRole,
      setViewRole,
      signInWithEmail,
      signUpWithEmail,
      signInWithGoogle,
      continueAsGuest,
      signOut,
    }),
    [
      user,
      loading,
      viewRole,
      setViewRole,
      signInWithEmail,
      signUpWithEmail,
      signInWithGoogle,
      continueAsGuest,
      signOut,
    ]
  );

  return (
    <AuthContext.Provider value={value}>
      {children}
    </AuthContext.Provider>
  );
}

// Custom authentication hook
export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);

  if (!ctx) {
    throw new Error('useAuth must be used inside <AuthProvider>');
  }

  return ctx;
}

// Export Supabase configuration status
export { isSupabaseConfigured };
