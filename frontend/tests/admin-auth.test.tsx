import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

// ---- fake Supabase: real AuthContext logic runs against it --------------------------------
const h = vi.hoisted(() => {
  type Cb = (event: string, session: unknown) => void;
  const state = {
    session: null as null | { user: Record<string, unknown> },
    profileRole: 'client' as string | null,
    apiMode: 'live' as 'live' | 'demo',
    listeners: [] as Cb[],
  };
  const makeUser = (email: string) => ({ id: '11111111-2222-3333-4444-555555555555', email, is_anonymous: false, user_metadata: { role: 'client' } });
  const emit = (event: string) => state.listeners.forEach((cb) => cb(event, state.session));
  const supabase = {
    auth: {
      getSession: vi.fn(async () => ({ data: { session: state.session } })),
      onAuthStateChange: vi.fn((cb: Cb) => {
        state.listeners.push(cb);
        return { data: { subscription: { unsubscribe: () => { state.listeners = state.listeners.filter((l) => l !== cb); } } } };
      }),
      signInWithPassword: vi.fn(async ({ email, password }: { email: string; password: string }) => {
        if (password !== 'admin123') return { data: { user: null, session: null }, error: { message: 'Invalid login credentials' } };
        state.session = { user: makeUser(email) };
        emit('SIGNED_IN');
        return { data: { user: state.session.user, session: state.session }, error: null };
      }),
      signOut: vi.fn(async () => { state.session = null; emit('SIGNED_OUT'); return { error: null }; }),
      updateUser: vi.fn(async () => ({ data: {}, error: null })),
    },
    from: vi.fn(() => ({
      select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: state.profileRole ? { role: state.profileRole } : null, error: null }) }) }),
    })),
  };
  return { state, supabase, makeUser };
});

vi.mock('../src/lib/supabase', () => ({ supabase: h.supabase, isSupabaseConfigured: true, STORAGE_BUCKET: 'deliverables' }));

vi.mock('../src/lib/api', async (importOriginal) => {
  const orig = await importOriginal<typeof import('../src/lib/api')>();
  const dispute = {
    id: 'd1d1d1d1-0000-0000-0000-000000000001', ticket_id: 'abcdef12-0000-0000-0000-000000000000', raised_by: 'x',
    reason: 'Freelancer missed the agreed milestone.', status: 'open', created_at: new Date().toISOString(),
  };
  return {
    ...orig,
    getApiMode: () => h.state.apiMode,
    subscribeApiMode: () => () => undefined,
    api: { ...orig.api, admin: { disputes: vi.fn(async () => [dispute]), resolveDispute: vi.fn(async () => ({ ...dispute, status: 'resolved' })) } },
  };
});

import App from '../src/App';
import { AuthProvider, sanitizeStoredUser } from '../src/context/AuthContext';
import { ToastProvider } from '../src/components/ui/Toast';
import { api } from '../src/lib/api';

const T = { timeout: 8000 };

function mount(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <ToastProvider><AuthProvider><App /></AuthProvider></ToastProvider>
    </MemoryRouter>,
  );
}

function fillLogin(email: string, password: string) {
  fireEvent.change(screen.getByPlaceholderText('you@company.com'), { target: { value: email } });
  fireEvent.change(screen.getByPlaceholderText('At least 6 characters'), { target: { value: password } });
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  h.state.session = null;
  h.state.profileRole = 'client';
  h.state.apiMode = 'live';
  h.state.listeners = [];
  vi.clearAllMocks();
});

describe('Admin login option', () => {
  it('Admin tab shows only email, password and Log in; Client tab keeps every option', async () => {
    mount('/login');
    await screen.findByRole('heading', { name: 'Welcome back' }, T);
    expect(screen.getByRole('tab', { name: 'Sign up' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Continue with Google/ })).toBeNull(); // Google sign-in was removed
    expect(screen.getByRole('button', { name: /Continue as Guest/ })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /^Admin/ }));
    expect(screen.getByRole('heading', { name: 'Admin sign in' })).toBeTruthy();
    expect(screen.queryByRole('tab', { name: 'Sign up' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Continue with Google/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Continue as Guest/ })).toBeNull();
    expect(screen.queryByText(/Guest sessions need no sign-in/)).toBeNull();
    expect(screen.queryByPlaceholderText('Asha Patil')).toBeNull();
    expect(screen.getByPlaceholderText('you@company.com')).toBeTruthy();
    expect(screen.getByPlaceholderText('At least 6 characters')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Log in' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /^Client/ }));
    expect(screen.getByRole('button', { name: /Continue as Guest/ })).toBeTruthy();
  });

  it('verified admin signs in via Supabase and lands on /admin/disputes with working dispute actions', async () => {
    h.state.profileRole = 'admin';
    mount('/login');
    fireEvent.click(await screen.findByRole('button', { name: /^Admin/ }, T));
    fillLogin('admin@gmail.com', 'admin123');
    fireEvent.click(screen.getByRole('button', { name: 'Log in' }));

    await screen.findByRole('heading', { name: /Dispute Resolution/ }, T);
    expect(h.supabase.auth.signInWithPassword).toHaveBeenCalledWith({ email: 'admin@gmail.com', password: 'admin123' });
    expect(h.supabase.from).toHaveBeenCalledWith('profiles');
    await screen.findByText('Freelancer missed the agreed milestone.', undefined, T);
    expect(api.admin.disputes).toHaveBeenCalled();
    // Admins are locked to the admin view: no demo role switcher.
    expect(screen.queryByRole('tablist', { name: 'Demo Role Switcher' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Resolve' }));
    fireEvent.change(await screen.findByPlaceholderText(/Summary of evidence/), { target: { value: 'Both parties agreed to resume.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Apply Decision' }));
    await waitFor(() => expect(api.admin.resolveDispute).toHaveBeenCalledWith('d1d1d1d1-0000-0000-0000-000000000001', 'resume', 'Both parties agreed to resume.'));
  });

  it('a non-admin account using the Admin tab is rejected and signed out', async () => {
    h.state.profileRole = 'client';
    mount('/login');
    fireEvent.click(await screen.findByRole('button', { name: /^Admin/ }, T));
    fillLogin('client@example.com', 'admin123');
    fireEvent.click(screen.getByRole('button', { name: 'Log in' }));

    await screen.findByText('This account does not have admin access.', undefined, T);
    expect(h.supabase.auth.signOut).toHaveBeenCalled();
    expect(screen.getByRole('heading', { name: 'Admin sign in' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: /Dispute Resolution/ })).toBeNull();
  });

  it('wrong admin password shows the Supabase error', async () => {
    mount('/login');
    fireEvent.click(await screen.findByRole('button', { name: /^Admin/ }, T));
    fillLogin('admin@gmail.com', 'wrong-pass');
    fireEvent.click(screen.getByRole('button', { name: 'Log in' }));
    await screen.findByText('Invalid login credentials', undefined, T);
  });
});

describe('Admin route authorization', () => {
  it('logged-out direct access to /admin/disputes goes to /login', async () => {
    mount('/admin/disputes');
    await screen.findByRole('heading', { name: 'Welcome back' }, T);
    expect(api.admin.disputes).not.toHaveBeenCalled();
  });

  it('a live client cannot reach admin by tampering with localStorage role state', async () => {
    h.state.session = { user: h.makeUser('client@example.com') };
    h.state.profileRole = 'client';
    localStorage.setItem('briefready.viewRole', 'admin');
    localStorage.setItem('briefready.pendingRole', 'admin');
    mount('/admin/disputes');

    await screen.findAllByRole('link', { name: /My Projects/ }, T);
    expect(screen.queryByRole('heading', { name: /Dispute Resolution/ })).toBeNull();
    expect(screen.queryByText('Admin access required')).toBeNull();
    expect(screen.queryAllByRole('tab', { name: 'Admin' })).toHaveLength(0);
    expect(api.admin.disputes).not.toHaveBeenCalled();
  });

  it('guest demo mode keeps the mock-only admin preview, with a tampered role clamped', async () => {
    h.state.apiMode = 'demo';
    sessionStorage.setItem('briefready.guestSession', JSON.stringify({ id: 'local-g1', name: 'Guest g1', email: null, role: 'admin', isGuest: true, isLocal: true }));
    localStorage.setItem('briefready.viewRole', 'admin');
    mount('/admin/disputes');
    await screen.findByRole('heading', { name: /Dispute Resolution/ }, T);
    expect(screen.getAllByRole('tab', { name: 'Admin' }).length).toBeGreaterThan(0);
  });
});

describe('sanitizeStoredUser', () => {
  it('never lets browser-stored users carry the admin role', () => {
    expect(sanitizeStoredUser({ id: 'x', name: 'x', email: null, role: 'admin', isLocal: true })?.role).toBe('client');
    expect(sanitizeStoredUser({ id: 'x', name: 'x', email: null, role: 'freelancer', isLocal: true })?.role).toBe('freelancer');
    expect(sanitizeStoredUser(null)).toBeNull();
  });
});
