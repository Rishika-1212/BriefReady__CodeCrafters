import { createContext, useCallback, useContext, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react';
import type { User } from '@supabase/supabase-js';
import { supabase } from '../lib/supabase';
import { resetMockData, setMockUser } from '../lib/mockFallback';
import { clearApiCache, getApiMode, setGuestDemoMode, subscribeApiMode } from '../lib/api';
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
  /** True only for a Supabase account whose `public.profiles.role` is 'admin' (UX hint; the API enforces it). */
  isAdmin: boolean;
  /** Admin view may render: a verified admin, or the mock-only demo preview (no live API calls). */
  canPreviewAdmin: boolean;
  setViewRole: (role: Role) => void;
  signInWithEmail: (email: string, password: string) => Promise<void>;
  signInAsAdmin: (email: string, password: string) => Promise<void>;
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

/** Supabase Auth enforces its own per-IP rate limits on sign-in/sign-up/recovery; explain them instead of echoing raw text. */
export class AuthRateLimitError extends Error {}

function authFailure(error: { message: string; status?: number; code?: string }): Error {
  if (error.status === 429 || error.code === 'over_request_rate_limit' || error.code === 'over_email_send_rate_limit') {
    return new AuthRateLimitError('Too many attempts from this network. Please wait a few minutes before trying again.');
  }
  return new Error(error.message);
}

/** Browser-stored roles are user-editable: never let them yield 'admin'. */
function nonAdminRole(value: unknown): Role {
  return value === 'freelancer' ? 'freelancer' : 'client';
}

/** Local/guest users live in web storage, so clamp any tampered role. */
export function sanitizeStoredUser(u: AppUser | null): AppUser | null {
  return u ? { ...u, role: nonAdminRole(u.role) } : null;
}

const inflightProfileRoles = new Map<string, Promise<string | null>>();

/** Reads the caller's role from `public.profiles` (RLS-readable, never client-writable). */
async function fetchProfileRole(userId: string): Promise<string | null> {
  if (!supabase) return null;
  const existing = inflightProfileRoles.get(userId);
  if (existing) return existing;
  const promise = (async () => {
    try {
      const { data, error } = await supabase.from('profiles').select('role').eq('id', userId).maybeSingle();
      if (error) return null;
      return typeof data?.role === 'string' ? data.role : null;
    } catch {
      return null;
    } finally {
      inflightProfileRoles.delete(userId);
    }
  })();
  inflightProfileRoles.set(userId, promise);
  return promise;
}

/** `admin` is granted only from the verified `profiles` row; `user_metadata.role` can never produce it. */
export function mapUser(u: User, profileRole?: string | null): AppUser {
  const meta = (u.user_metadata ?? {}) as Record<string, unknown>;
  const stored = localStorage.getItem(PENDING_ROLE_KEY);
  const role: Role =
    profileRole === 'admin' && !u.is_anonymous
      ? 'admin'
      : meta.role === 'freelancer' || meta.role === 'client' ? meta.role : nonAdminRole(stored);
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
    role: nonAdminRole(opts.role),
    isGuest: opts.guest,
    isLocal: true,
  };
  if (opts.guest) sessionStorage.setItem(GUEST_KEY, JSON.stringify(user));
  else localStorage.setItem(LOCAL_KEY, JSON.stringify(user));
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
    const local = sanitizeStoredUser(readStored<AppUser>(LOCAL_KEY));
    const guest = sanitizeStoredUser(readStoredFromSession<AppUser>(GUEST_KEY));
    // Older builds stored guests permanently and authenticated them with Supabase.
    if (local?.isGuest) localStorage.removeItem(LOCAL_KEY);
    if (guest) setUser(guest);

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
        setUser(guest);
      } else if (data.session?.user) {
        const sessionUser = data.session.user;
        const profileRole = await fetchProfileRole(sessionUser.id);
        if (!alive) return;
        setUser(mapUser(sessionUser, profileRole));
      } else setUser(guest ?? local);
      setLoading(false);
    });

    const { data: sub } = sb.auth.onAuthStateChange((event, session) => {
      if (!alive || event === 'INITIAL_SESSION') return;
      if (event === 'SIGNED_OUT' || event === 'SIGNED_IN' || event === 'USER_UPDATED') {
        clearApiCache();
      }
      if (session?.user) {
        const sessionUser = session.user;
        if (event === 'SIGNED_IN') resetView(); // a new sign-in never inherits the previous account's view
        const mapped = mapUser(sessionUser);
        // Token refreshes etc. must not drop a role already verified from `profiles`.
        setUser((prev) => (prev && prev.id === mapped.id && prev.role === 'admin' ? { ...mapped, role: 'admin' } : mapped));
        if (event === 'SIGNED_IN' || event === 'USER_UPDATED') {
          // Deferred: calling Supabase inside this callback can deadlock supabase-js.
          setTimeout(() => {
            void fetchProfileRole(sessionUser.id).then((profileRole) => {
              if (!alive) return;
              setUser((prev) => (prev && prev.id === sessionUser.id ? mapUser(sessionUser, profileRole) : prev));
            });
          }, 0);
        }
        const meta = (session.user.user_metadata ?? {}) as Record<string, unknown>;
        if (event === 'SIGNED_IN' && !meta.role && localStorage.getItem(PENDING_ROLE_KEY)) {
          void sb.auth.updateUser({ data: { role: mapped.role } });
        }
      } else if (event === 'SIGNED_OUT') {
        resetView();
        setUser(sanitizeStoredUser(readStoredFromSession<AppUser>(GUEST_KEY) ?? readStored<AppUser>(LOCAL_KEY)));
      }
    });
    return () => {
      alive = false;
      sub.subscription.unsubscribe();
    };
  }, []);

  const apiMode = useSyncExternalStore(subscribeApiMode, getApiMode, getApiMode);
  const isAdmin = Boolean(user && user.role === 'admin' && !user.isLocal && !user.isGuest);
  const canPreviewAdmin = isAdmin || apiMode === 'demo';
  // Authenticated Supabase accounts (everything except guest / local demo sessions) cannot switch views.
  const isLiveMode = Boolean(supabase) && !user?.isLocal && !user?.isGuest;
  // Verified admins are locked to the admin view and other live accounts to their real role; only guest and
  // local demo sessions may switch views (admin there is a mock-only preview). The API stays authoritative.
  const viewRole: Role = isAdmin
    ? 'admin'
    : isLiveMode
      ? nonAdminRole(user?.role)
      : storedView === 'admin'
        ? (canPreviewAdmin ? 'admin' : nonAdminRole(user?.role))
        : (storedView ?? nonAdminRole(user?.role));

  useEffect(() => {
    setMockUser(user ? { id: user.id, name: user.name, isGuest: Boolean(user.isGuest) } : null);
    setGuestDemoMode(Boolean(user?.isGuest));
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
        setUser(makeLocalUser({ email, role: nonAdminRole(localStorage.getItem(PENDING_ROLE_KEY)), guest: false }));
        return;
      }
      const { error } = await supabase.auth.signInWithPassword({ email, password });
      if (error) throw authFailure(error);
    },
    [resetView],
  );

  const signInAsAdmin = useCallback(
    async (email: string, password: string) => {
      resetView();
      if (!supabase) throw new Error('Admin login needs Supabase. Add your Supabase keys to .env.');
      const { data, error } = await supabase.auth.signInWithPassword({ email, password });
      if (error) throw authFailure(error);
      const profileRole = await fetchProfileRole(data.user.id);
      if (profileRole !== 'admin') {
        await supabase.auth.signOut();
        throw new Error('This account does not have admin access.');
      }
      setUser(mapUser(data.user, profileRole));
    },
    [resetView],
  );

  const signUpWithEmail = useCallback(
    async ({ email, password, name, role }: SignUpInput) => {
      if (role === 'admin') throw new Error('Admin accounts cannot be created from the app.');
      resetView();
      localStorage.setItem(PENDING_ROLE_KEY, role);
      if (!supabase) {
        setUser(makeLocalUser({ email, name, role, guest: false }));
        return { needsConfirmation: false };
      }
      const { data, error } = await supabase.auth.signUp({ email, password, options: { data: { display_name: name, role } } });
      if (error) throw authFailure(error);
      return { needsConfirmation: !data.session };
    },
    [resetView],
  );

  const signInWithGoogle = useCallback(async (role: Role) => {
    if (role === 'admin') throw new Error('Admins sign in with email and password.');
    if (!supabase) throw new Error('Google sign-in needs Supabase. Add your keys to .env, or continue as a guest.');
    localStorage.setItem(PENDING_ROLE_KEY, role);
    const { error } = await supabase.auth.signInWithOAuth({ provider: 'google', options: { redirectTo: window.location.origin } });
    if (error) throw authFailure(error);
  }, []);

  const continueAsGuest = useCallback(
    async (role: Role) => {
      if (role === 'admin') throw new Error('Guest sessions cannot sign in as admin.');
      resetView();
      localStorage.setItem(PENDING_ROLE_KEY, role);
      setUser(makeLocalUser({ role, guest: true }));
      return { usedLocalFallback: true };
    },
    [resetView],
  );

  const signOut = useCallback(async () => {
    clearApiCache();
    localStorage.removeItem(LOCAL_KEY);
    sessionStorage.removeItem(GUEST_KEY);
    localStorage.removeItem(PENDING_ROLE_KEY);
    resetView();
    if (user?.isGuest) resetMockData();
    if (supabase) await supabase.auth.signOut();
    setUser(null);
  }, [resetView, user]);

  const value = useMemo<AuthContextValue>(
    () => ({ user, loading, viewRole, isAdmin, canPreviewAdmin, setViewRole, signInWithEmail, signInAsAdmin, signUpWithEmail, signInWithGoogle, continueAsGuest, signOut }),
    [user, loading, viewRole, isAdmin, canPreviewAdmin, setViewRole, signInWithEmail, signInAsAdmin, signUpWithEmail, signInWithGoogle, continueAsGuest, signOut],
  );
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside <AuthProvider>');
  return ctx;
}

function readStoredFromSession<T>(key: string): T | null {
  try {
    const raw = sessionStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}
