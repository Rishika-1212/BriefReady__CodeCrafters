import { describe, expect, it, vi, beforeEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { User } from '@supabase/supabase-js';
import { AuthProvider, useAuth } from '../src/context/AuthContext';

const mockState = vi.hoisted(() => ({
  supabase: null as null | {
    auth: {
      getSession: ReturnType<typeof vi.fn>;
      onAuthStateChange: ReturnType<typeof vi.fn>;
      signOut: ReturnType<typeof vi.fn>;
      updateUser: ReturnType<typeof vi.fn>;
    };
  },
  authCallback: null as null | ((event: string, session: { user: User } | null) => void),
}));

vi.mock('../src/lib/supabase', () => ({
  get supabase() {
    return mockState.supabase;
  },
  get isSupabaseConfigured() {
    return Boolean(mockState.supabase);
  },
}));

function makeSupabaseUser(id: string, role: string): User {
  return {
    id,
    app_metadata: {},
    user_metadata: { role, name: `User ${id}` },
    aud: 'authenticated',
    created_at: '2026-01-01T00:00:00.000Z',
    email: `${id}@example.com`,
    is_anonymous: false,
  } as User;
}

function RoleProbe() {
  const { user, loading, viewRole, setViewRole, signOut } = useAuth();
  if (loading) return <div>loading</div>;
  return (
    <div>
      <span data-testid="user-role">{user?.role ?? 'none'}</span>
      <span data-testid="view-role">{viewRole}</span>
      <button onClick={() => setViewRole('freelancer')}>Switch Freelancer</button>
      <button onClick={() => setViewRole('admin')}>Switch Admin</button>
      <button onClick={() => void signOut()}>Sign Out</button>
    </div>
  );
}

describe('AuthProvider viewRole & live mode', () => {
  beforeEach(() => {
    localStorage.clear();
    mockState.supabase = null;
    mockState.authCallback = null;
  });

  it('allows role switching in demo mode', async () => {
    render(
      <AuthProvider>
        <RoleProbe />
      </AuthProvider>,
    );

    expect(await screen.findByTestId('view-role')).toBeTruthy();
    expect(screen.getByTestId('view-role').textContent).toBe('client');

    fireEvent.click(screen.getByText('Switch Freelancer'));
    expect(screen.getByTestId('view-role').textContent).toBe('freelancer');
    expect(localStorage.getItem('briefready.viewRole')).toBe('freelancer');
  });

  it('ignores stale localStorage role override in live Supabase mode', async () => {
    localStorage.setItem('briefready.viewRole', 'admin');
    const liveUser = makeSupabaseUser('u-1', 'client');

    mockState.supabase = {
      auth: {
        getSession: vi.fn().mockResolvedValue({ data: { session: { user: liveUser } } }),
        onAuthStateChange: vi.fn((cb) => {
          mockState.authCallback = cb;
          return { data: { subscription: { unsubscribe: vi.fn() } } };
        }),
        signOut: vi.fn().mockResolvedValue({}),
        updateUser: vi.fn().mockResolvedValue({}),
      },
    };

    render(
      <AuthProvider>
        <RoleProbe />
      </AuthProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('user-role').textContent).toBe('client');
    });
    expect(screen.getByTestId('view-role').textContent).toBe('client');
  });

  it('prevents setViewRole from changing effective role in live Supabase mode', async () => {
    const liveUser = makeSupabaseUser('u-2', 'freelancer');

    mockState.supabase = {
      auth: {
        getSession: vi.fn().mockResolvedValue({ data: { session: { user: liveUser } } }),
        onAuthStateChange: vi.fn((cb) => {
          mockState.authCallback = cb;
          return { data: { subscription: { unsubscribe: vi.fn() } } };
        }),
        signOut: vi.fn().mockResolvedValue({}),
        updateUser: vi.fn().mockResolvedValue({}),
      },
    };

    render(
      <AuthProvider>
        <RoleProbe />
      </AuthProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('view-role').textContent).toBe('freelancer');
    });

    fireEvent.click(screen.getByText('Switch Admin'));
    expect(screen.getByTestId('view-role').textContent).toBe('freelancer');
    expect(localStorage.getItem('briefready.viewRole')).toBeNull();
  });

  it('does not retain an incorrect role across sign-out or account change', async () => {
    const userA = makeSupabaseUser('u-a', 'freelancer');
    const userB = makeSupabaseUser('u-b', 'client');

    mockState.supabase = {
      auth: {
        getSession: vi.fn().mockResolvedValue({ data: { session: { user: userA } } }),
        onAuthStateChange: vi.fn((cb) => {
          mockState.authCallback = cb;
          return { data: { subscription: { unsubscribe: vi.fn() } } };
        }),
        signOut: vi.fn().mockResolvedValue({}),
        updateUser: vi.fn().mockResolvedValue({}),
      },
    };

    render(
      <AuthProvider>
        <RoleProbe />
      </AuthProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('view-role').textContent).toBe('freelancer');
    });

    await act(async () => {
      mockState.authCallback?.('SIGNED_OUT', null);
    });
    expect(screen.getByTestId('user-role').textContent).toBe('none');
    expect(screen.getByTestId('view-role').textContent).toBe('client');

    await act(async () => {
      mockState.authCallback?.('SIGNED_IN', { user: userB });
    });
    expect(screen.getByTestId('user-role').textContent).toBe('client');
    expect(screen.getByTestId('view-role').textContent).toBe('client');
  });
});
