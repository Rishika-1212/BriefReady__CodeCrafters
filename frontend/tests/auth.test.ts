import { beforeEach, describe, expect, it } from 'vitest';
import type { User } from '@supabase/supabase-js';
import { mapUser } from '../src/context/AuthContext';

function makeSupabaseUser(overrides: Partial<User> = {}): User {
  return {
    id: 'user-1234',
    app_metadata: {},
    user_metadata: {},
    aud: 'authenticated',
    created_at: '2026-01-01T00:00:00.000Z',
    email: 'member@example.com',
    is_anonymous: false,
    ...overrides,
  } as User;
}

describe('mapUser', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('never grants admin from user_metadata.role (admin comes only from the verified profiles row)', () => {
    const mapped = mapUser(makeSupabaseUser({ user_metadata: { role: 'admin', name: 'Ada Admin' } }));
    expect(mapped.role).toBe('client');
    expect(mapped.name).toBe('Ada Admin');
  });

  it('grants admin only when the profiles row says so (and never to anonymous users)', () => {
    expect(mapUser(makeSupabaseUser(), 'admin').role).toBe('admin');
    expect(mapUser(makeSupabaseUser({ is_anonymous: true }), 'admin').role).toBe('client');
    expect(mapUser(makeSupabaseUser({ user_metadata: { role: 'freelancer' } }), 'client').role).toBe('freelancer');
  });

  it('preserves freelancer and client roles', () => {
    expect(mapUser(makeSupabaseUser({ user_metadata: { role: 'freelancer' } })).role).toBe('freelancer');
    expect(mapUser(makeSupabaseUser({ user_metadata: { role: 'client' } })).role).toBe('client');
  });

  it('defaults to client when role is missing, user, or unexpected', () => {
    expect(mapUser(makeSupabaseUser({ user_metadata: {} })).role).toBe('client');
    expect(mapUser(makeSupabaseUser({ user_metadata: { role: 'user' } })).role).toBe('client');
    expect(mapUser(makeSupabaseUser({ user_metadata: { role: 'superadmin' } })).role).toBe('client');
  });

  it('handles missing or null user_metadata safely without granting admin', () => {
    expect(mapUser(makeSupabaseUser({ user_metadata: undefined as unknown as Record<string, unknown> })).role).toBe('client');
    expect(mapUser(makeSupabaseUser({ user_metadata: null as unknown as Record<string, unknown> })).role).toBe('client');
  });

  it('never grants admin via localStorage pendingRole', () => {
    localStorage.setItem('briefready.pendingRole', 'admin');
    expect(mapUser(makeSupabaseUser({ user_metadata: {} })).role).toBe('client');
  });
});
