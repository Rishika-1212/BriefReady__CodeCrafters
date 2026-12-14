import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

// ---- fake Supabase (auth + storage) -------------------------------------------------------
const h = vi.hoisted(() => {
  const state = { authError: null as null | { message: string; status?: number; code?: string } };
  const storageBucket = {
    uploadToSignedUrl: vi.fn(async () => ({ data: { path: 'p' }, error: null as null | { message: string } })),
    createSignedUrl: vi.fn(async () => ({ data: { signedUrl: 'https://signed' } })),
  };
  const supabase = {
    auth: {
      getSession: vi.fn(async () => ({ data: { session: null } })),
      onAuthStateChange: vi.fn(() => ({ data: { subscription: { unsubscribe: () => undefined } } })),
      signInWithPassword: vi.fn(async () => ({
        data: { user: null, session: null },
        error: state.authError ?? { message: 'Invalid login credentials', status: 400 },
      })),
      signOut: vi.fn(async () => ({ error: null })),
    },
    from: vi.fn(() => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }) })),
    storage: { from: vi.fn(() => storageBucket) },
  };
  return { state, supabase, storageBucket };
});

vi.mock('../src/lib/supabase', () => ({ supabase: h.supabase, isSupabaseConfigured: true, STORAGE_BUCKET: 'deliverables' }));
vi.mock('../src/lib/api', async (importOriginal) => {
  const orig = await importOriginal<typeof import('../src/lib/api')>();
  return { ...orig, getApiMode: () => 'live', subscribeApiMode: () => () => undefined };
});

import App from '../src/App';
import { AuthProvider } from '../src/context/AuthContext';
import { ToastProvider } from '../src/components/ui/Toast';
import { api, ApiError, parseRetryAfter } from '../src/lib/api';
import { contentTypeOf, discardDeliverable, uploadDeliverable } from '../src/features/chat/storage';

const SERVER = '3c9f0a8e-1b2d-4e5f-8a7b-6c5d4e3f2a1b';
const SLOT = { bucket: 'deliverables', path: `${SERVER}/u/abc-spec.pdf`, token: 'tok', signed_url: 'https://s', expires_in: 7200, max_bytes: 26214400 };

function jsonResponse(status: number, body: unknown, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });
}

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  h.state.authError = null;
  vi.clearAllMocks();
  fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('429 handling in the API client', () => {
  it('exposes the server message and Retry-After seconds', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse(429, { detail: 'Too many file uploads: the limit is 5 per minute. Please try again in 42 seconds.' }, { 'Retry-After': '42' }),
    );
    const err = await api.uploads.authorize(SERVER, { filename: 'a.pdf', size: 1, content_type: 'application/pdf' }).catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err.status).toBe(429);
    expect(err.retryAfter).toBe(42);
    expect(err.detail).toMatch(/5 per minute/);
  });

  it('builds a readable message when the 429 has no JSON body', async () => {
    fetchMock.mockResolvedValueOnce(new Response('slow down', { status: 429, headers: { 'Retry-After': '7' } }));
    const err = await api.uploads.authorize(SERVER, { filename: 'a.pdf', size: 1, content_type: 'application/pdf' }).catch((e) => e);
    expect(err.detail).toBe('Too many requests. Please try again in 7 seconds.');
  });

  it('parses delay-seconds and HTTP-date Retry-After values', () => {
    expect(parseRetryAfter('120')).toBe(120);
    expect(parseRetryAfter(null)).toBeNull();
    expect(parseRetryAfter('nonsense')).toBeNull();
    const inAMinute = new Date(Date.now() + 60_000).toUTCString();
    expect(parseRetryAfter(inAMinute)).toBeGreaterThan(50);
  });
});

describe('Deliverable uploads go through the API-issued signed URL', () => {
  const file = (name: string, type: string, size = 10) => new File([new Uint8Array(size)], name, { type });

  it('authorizes first, then uploads the bytes straight to Storage with the one-time token', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(201, SLOT));
    const meta = await uploadDeliverable(SERVER, file('spec.pdf', 'application/pdf'));
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toMatch(new RegExp(`/api/v1/servers/${SERVER}/uploads$`));
    expect(JSON.parse(init.body)).toEqual({ filename: 'spec.pdf', size: 10, content_type: 'application/pdf' });
    expect(h.storageBucket.uploadToSignedUrl).toHaveBeenCalledWith(SLOT.path, 'tok', expect.any(File), { contentType: 'application/pdf' });
    expect(meta).toEqual({ name: 'spec.pdf', size: 10, url: null, path: SLOT.path });
  });

  it('never touches Storage when the API refuses (rate limit, type, quota)', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(429, { detail: 'Too many file uploads' }, { 'Retry-After': '30' }));
    await expect(uploadDeliverable(SERVER, file('spec.pdf', 'application/pdf'))).rejects.toThrow('Too many file uploads');
    expect(h.storageBucket.uploadToSignedUrl).not.toHaveBeenCalled();
  });

  it('rejects files over 25 MB before contacting anything', async () => {
    await expect(uploadDeliverable(SERVER, file('big.zip', 'application/zip', 25 * 1024 * 1024 + 1))).rejects.toThrow(/25 MB/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('guesses a MIME type when the browser gives none', () => {
    expect(contentTypeOf(file('notes.txt', ''))).toBe('text/plain');
    expect(contentTypeOf(file('photo.JPG', ''))).toBe('image/jpeg');
    expect(contentTypeOf(file('brief.docx', ''))).toContain('wordprocessingml');
    expect(contentTypeOf(file('mystery.xyz', ''))).toBe('application/octet-stream');
    expect(contentTypeOf(file('a.png', 'image/png'))).toBe('image/png');
  });

  it('discards an upload whose message could not be created', async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
    await discardDeliverable(SERVER, { name: 'spec.pdf', size: 10, url: null, path: SLOT.path });
    const [url, init] = fetchMock.mock.calls[0];
    expect(init.method).toBe('DELETE');
    expect(url).toContain(`/api/v1/servers/${SERVER}/uploads?path=${encodeURIComponent(SLOT.path)}`);
  });
});

describe('Password visibility toggle', () => {
  it('shows and hides the password with an eye button', async () => {
    render(
      <MemoryRouter initialEntries={['/login']}>
        <ToastProvider><AuthProvider><App /></AuthProvider></ToastProvider>
      </MemoryRouter>,
    );
    const input = (await screen.findByPlaceholderText('At least 6 characters', undefined, { timeout: 8000 })) as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'secret-pass' } });
    expect(input.type).toBe('password');

    fireEvent.click(screen.getByRole('button', { name: 'Show password' }));
    expect(input.type).toBe('text');
    expect(input.value).toBe('secret-pass');

    fireEvent.click(screen.getByRole('button', { name: 'Hide password' }));
    expect(input.type).toBe('password');
  });
});

describe('Login brute-force backoff', () => {
  const T = { timeout: 8000 };
  function mountLogin() {
    return render(
      <MemoryRouter initialEntries={['/login']}>
        <ToastProvider><AuthProvider><App /></AuthProvider></ToastProvider>
      </MemoryRouter>,
    );
  }
  async function attempt() {
    fireEvent.change(screen.getByPlaceholderText('you@company.com'), { target: { value: 'a@b.co' } });
    fireEvent.change(screen.getByPlaceholderText('At least 6 characters'), { target: { value: 'wrong-pass' } });
    fireEvent.click(screen.getByRole('button', { name: /^Log in/ }));
  }

  it('locks the form after repeated failures without calling Supabase again', async () => {
    mountLogin();
    await screen.findByRole('heading', { name: 'Welcome back' }, T);
    for (let i = 1; i <= 3; i++) {
      await attempt();
      await waitFor(() => expect(h.supabase.auth.signInWithPassword).toHaveBeenCalledTimes(i), T);
      await screen.findByText('Invalid login credentials', undefined, T);
    }
    await attempt();
    await screen.findByText(/Too many failed attempts\. Please wait \d+ seconds/, undefined, T);
    expect(h.supabase.auth.signInWithPassword).toHaveBeenCalledTimes(3);
  });

  it('explains Supabase Auth rate limiting instead of showing the raw error', async () => {
    h.state.authError = { message: 'Request rate limit reached', status: 429, code: 'over_request_rate_limit' };
    mountLogin();
    await screen.findByRole('heading', { name: 'Welcome back' }, T);
    await attempt();
    await screen.findByText(/Too many attempts from this network/, undefined, T);
    await attempt();
    await screen.findByText(/Too many failed attempts/, undefined, T);
    expect(h.supabase.auth.signInWithPassword).toHaveBeenCalledTimes(1);
  });
});
