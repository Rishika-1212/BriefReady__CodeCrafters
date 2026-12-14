import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const ADMIN_ID = '11111111-2222-3333-4444-555555555555';
const PRIYA = 'aaaaaaaa-0000-0000-0000-000000000001';
const ROHAN = 'bbbbbbbb-0000-0000-0000-000000000002';

const h = vi.hoisted(() => {
  const state = { profileRole: 'admin' as string, apiMode: 'live' as 'live' | 'demo', signedIn: true };
  const user = { id: '11111111-2222-3333-4444-555555555555', email: 'admin@gmail.com', is_anonymous: false, user_metadata: {} };
  const supabase = {
    auth: {
      getSession: async () => ({ data: { session: state.signedIn ? { user } : null } }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => undefined } } }),
      signInWithPassword: async () => ({ data: {}, error: null }),
      signOut: async () => ({ error: null }),
      updateUser: async () => ({ data: {}, error: null }),
    },
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { role: state.profileRole }, error: null }) }) }) }),
  };
  return { state, supabase };
});

vi.mock('../src/lib/supabase', () => ({ supabase: h.supabase, isSupabaseConfigured: true, STORAGE_BUCKET: 'deliverables' }));

const now = '2026-11-01T10:00:00Z';
const priya = { id: PRIYA, name: 'Priya Nair', email: 'priya@example.com', avatar_url: 'https://avatars.example.com/priya.png', created_at: now };
const rohan = { id: ROHAN, name: 'Rohan Waghmare', email: 'rohan@example.com', avatar_url: null, created_at: now };
const mocks = vi.hoisted(() => ({
  clients: vi.fn(), client: vi.fn(), freelancers: vi.fn(), freelancer: vi.fn(), disputes: vi.fn(async () => []),
  deleteUser: vi.fn(),
}));

vi.mock('../src/lib/api', async (importOriginal) => {
  const orig = await importOriginal<typeof import('../src/lib/api')>();
  return {
    ...orig,
    getApiMode: () => h.state.apiMode,
    subscribeApiMode: () => () => undefined,
    api: { ...orig.api, admin: { ...orig.api.admin, ...mocks } },
  };
});

import App from '../src/App';
import { AuthProvider } from '../src/context/AuthContext';
import { ToastProvider } from '../src/components/ui/Toast';

const T = { timeout: 8000 };
const page = <X,>(items: X[]) => ({ items, total: items.length, page: 1, page_size: 24 });

function mount(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <ToastProvider><AuthProvider><App /></AuthProvider></ToastProvider>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  h.state.profileRole = 'admin';
  h.state.apiMode = 'live';
  h.state.signedIn = true;
  vi.clearAllMocks();
  mocks.clients.mockImplementation(async ({ q }: { q?: string } = {}) =>
    page([priya].filter((c) => !q || c.name.toLowerCase().includes(q.toLowerCase()) || c.email.includes(q)).map((c) => ({
      ...c, tickets_posted: 28, projects_total: 28, projects_completed: 27, projects_active: 1, disputes_count: 0,
    }))));
  mocks.client.mockImplementation(async (id: string) => {
    if (id !== PRIYA) throw new Error('Client not found');
    return {
      ...priya,
      stats: { tickets_total: 2, tickets_posted: 2, tickets_draft: 0, tickets_open: 1, tickets_cancelled: 0, projects_total: 1, projects_active: 1, projects_completed: 0, projects_disputed: 0, disputes_count: 0 },
      tickets: [
        { id: 't1', title: 'Dance academy billing system', status: 'in_progress', created_at: now, published_at: now, completed_at: null, budget_min: '40000', budget_max: '60000', agreed_price: '52000', proposals_count: 3, server_id: 's1', server_status: 'active', freelancer_id: ROHAN, freelancer_name: 'Rohan Waghmare' },
        { id: 't2', title: 'Bakery landing page', status: 'open', created_at: now, published_at: now, completed_at: null, budget_min: '10000', budget_max: '20000', agreed_price: null, proposals_count: 0, server_id: null, server_status: null, freelancer_id: null, freelancer_name: null },
      ],
      freelancers: [{ id: ROHAN, name: 'Rohan Waghmare', avatar_url: null, projects_count: 1, completed_count: 0, last_project_at: now }],
      disputes: [],
    };
  });
  mocks.freelancers.mockImplementation(async () => page([{ ...rohan, headline: 'Django developer', skills: ['django', 'python', 'postgresql', 'aws', 'docker'], proposals_count: 12, projects_completed: 9, projects_active: 1, rating: 4.75, review_count: 8 }]));
  mocks.freelancer.mockImplementation(async (id: string) => {
    if (id !== ROHAN) throw new Error('Freelancer not found');
    return {
      ...rohan, has_freelancer_profile: true, headline: 'Django developer', bio: 'Builds billing systems.', skills: ['django', 'python'],
      location: 'Pune', availability: 'available', portfolio_url: 'javascript:alert(1)', github_url: 'https://github.com/rohan',
      min_project_budget: '20000', max_project_budget: null, last_active_at: now,
      stats: { proposals_total: 2, proposals_pending: 1, proposals_accepted: 1, proposals_rejected: 0, proposals_withdrawn: 0, projects_total: 1, projects_active: 1, projects_completed: 0, projects_disputed: 0, rating: null, review_count: 0 },
      projects: [{ server_id: 's1', ticket_id: 't1', title: 'Dance academy billing system', server_status: 'active', ticket_status: 'in_progress', agreed_price: '52000', client_id: PRIYA, client_name: 'Priya Nair', created_at: now, completed_at: null }],
      proposals: [
        { id: 'p1', ticket_id: 't1', ticket_title: 'Dance academy billing system', ticket_status: 'in_progress', client_name: 'Priya Nair', price: '52000', timeline_days: 30, status: 'accepted', created_at: now },
        { id: 'p2', ticket_id: 't9', ticket_title: 'Gym booking app', ticket_status: 'open', client_name: 'Aditi Kale', price: '30000', timeline_days: 20, status: 'pending', created_at: now },
      ],
      clients: [{ id: PRIYA, name: 'Priya Nair', avatar_url: null, projects_count: 1, completed_count: 0, last_project_at: now }],
      past_projects: [],
    };
  });
});

describe('Admin platform directory', () => {
  it('admin sidebar has Dispute Queue, Clients, Freelancers and Settings, and each opens its page', async () => {
    mount('/admin/disputes');
    await screen.findByRole('heading', { name: /Dispute Resolution/ }, T);
    const nav = screen.getAllByRole('navigation', { name: 'Primary' })[0];
    expect(within(nav).getAllByRole('link').map((l) => l.textContent)).toEqual(['Dispute Queue', 'Clients', 'Freelancers', 'Warning History', 'Settings']);

    fireEvent.click(within(nav).getByRole('link', { name: 'Clients' }));
    await screen.findByRole('heading', { name: 'Clients' }, T);
    fireEvent.click(within(nav).getByRole('link', { name: 'Freelancers' }));
    await screen.findByRole('heading', { name: 'Freelancers' }, T);
    fireEvent.click(within(nav).getByRole('link', { name: 'Settings' }));
    await screen.findByRole('heading', { name: 'Settings' }, T);
    fireEvent.click(within(nav).getByRole('link', { name: 'Dispute Queue' }));
    await screen.findByRole('heading', { name: /Dispute Resolution/ }, T);
    expect(mocks.disputes).toHaveBeenCalled();
  });

  it('clients list shows API data, searches, and opens the right client with projects and relationships', async () => {
    mount('/admin/clients');
    const card = await screen.findByRole('link', { name: 'View client Priya Nair' }, T);
    expect(within(card).getByText('priya@example.com')).toBeTruthy();
    expect(within(card).getByText('Tickets posted')).toBeTruthy();
    expect(within(card).getByText('28')).toBeTruthy();
    expect(screen.getByText('1 registered client')).toBeTruthy();
    // Broken avatar URL falls back to initials.
    const img = card.querySelector('img')!;
    fireEvent.error(img);
    expect(card.querySelector('img')).toBeNull();
    expect(within(card).getByText('PN')).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Search clients'), { target: { value: 'nobody' } });
    await screen.findByText('No matching clients', undefined, T);
    expect(mocks.clients).toHaveBeenLastCalledWith({ q: 'nobody', page: 1, pageSize: 24 });
    fireEvent.change(screen.getByLabelText('Search clients'), { target: { value: 'priya' } });
    fireEvent.click(await screen.findByRole('link', { name: 'View client Priya Nair' }, T));

    await screen.findByRole('heading', { name: 'Priya Nair' }, T);
    expect(mocks.client).toHaveBeenCalledWith(PRIYA);
    expect(screen.getByText('Dance academy billing system')).toBeTruthy();
    expect(screen.getByText('Not assigned')).toBeTruthy();
    expect(screen.getByText('₹52,000')).toBeTruthy();
    expect(screen.getByText('₹10,000 – ₹20,000')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'View freelancer Rohan Waghmare' })).toBeTruthy();

    // Back keeps the previous search.
    fireEvent.click(screen.getByRole('link', { name: /All clients/ }));
    await screen.findByRole('link', { name: 'View client Priya Nair' }, T);
    expect((screen.getByLabelText('Search clients') as HTMLInputElement).value).toBe('priya');

    // Relationship link from a ticket row goes to the assigned freelancer.
    fireEvent.click(screen.getByRole('link', { name: 'View client Priya Nair' }));
    fireEvent.click(await screen.findByRole('link', { name: 'Rohan Waghmare' }, T));
    await screen.findByRole('heading', { name: 'Rohan Waghmare' }, T);
    expect(mocks.freelancer).toHaveBeenCalledWith(ROHAN);
  });

  it('freelancers list and detail show skills, proposals, projects and clients without inventing data', async () => {
    mount('/admin/freelancers');
    const card = await screen.findByRole('link', { name: 'View freelancer Rohan Waghmare' }, T);
    expect(within(card).getByText('django')).toBeTruthy();
    expect(within(card).getByText('+1')).toBeTruthy();
    expect(within(card).getByText('4.8 ★')).toBeTruthy();
    fireEvent.click(card);

    await screen.findByRole('heading', { name: 'Rohan Waghmare' }, T);
    expect(screen.getByText('Builds billing systems.')).toBeTruthy();
    expect(screen.getByText('Gym booking app')).toBeTruthy();
    expect(screen.getByText('No reviews')).toBeTruthy();
    expect(screen.getByText('No past projects listed on the profile.')).toBeTruthy();
    expect(screen.getByText('No portfolio link')).toBeTruthy(); // unsafe URL is not rendered as a link
    expect(screen.getByRole('link', { name: /GitHub/ }).getAttribute('rel')).toContain('noopener');
    expect(screen.getByRole('link', { name: 'View client Priya Nair' })).toBeTruthy();
  });

  it('admin can delete a user after confirming, and a server refusal is shown without leaving the page', async () => {
    mocks.deleteUser.mockReset();
    mocks.deleteUser.mockRejectedValueOnce(new Error('This user has an active or disputed project.')).mockResolvedValueOnce(undefined);
    mount(`/admin/clients/${PRIYA}`);
    await screen.findByRole('heading', { name: 'Priya Nair' }, T);

    fireEvent.click(screen.getByRole('button', { name: 'Delete account' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(mocks.deleteUser).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Delete account' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete permanently' }));
    await screen.findByText('This user has an active or disputed project.', undefined, T);
    expect(screen.getByRole('heading', { name: 'Priya Nair' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Delete permanently' }));
    await screen.findByText('1 registered client', undefined, T);
    expect(mocks.deleteUser).toHaveBeenCalledTimes(2);
    expect(mocks.deleteUser).toHaveBeenLastCalledWith(PRIYA);
  });

  it('unknown ids show a not-found state', async () => {
    mount('/admin/clients/does-not-exist');
    await screen.findByText('Client not found', undefined, T);
    expect(screen.getByRole('link', { name: /All clients/ })).toBeTruthy();
  });

  it('API errors show a retryable error notice', async () => {
    mocks.freelancers.mockRejectedValueOnce(new Error('Admin privileges required'));
    mount('/admin/freelancers');
    await screen.findByText('Admin privileges required', undefined, T);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await screen.findByRole('link', { name: 'View freelancer Rohan Waghmare' }, T);
  });

  it('non-admin accounts are redirected away from every directory route without API calls', async () => {
    h.state.profileRole = 'client';
    localStorage.setItem('briefready.viewRole', 'admin');
    for (const path of ['/admin/clients', `/admin/clients/${PRIYA}`, '/admin/freelancers', `/admin/freelancers/${ROHAN}`]) {
      const view = mount(path);
      await screen.findAllByRole('link', { name: /My Projects/ }, T);
      expect(screen.queryByRole('heading', { name: /^(Clients|Freelancers|Priya Nair|Rohan Waghmare)$/ })).toBeNull();
      view.unmount();
    }
    expect(mocks.clients).not.toHaveBeenCalled();
    expect(mocks.client).not.toHaveBeenCalled();
    expect(mocks.freelancers).not.toHaveBeenCalled();
    expect(mocks.freelancer).not.toHaveBeenCalled();
  });

  it('logged-out access goes to login', async () => {
    h.state.signedIn = false;
    mount('/admin/freelancers');
    await screen.findByRole('heading', { name: 'Welcome back' }, T);
    expect(mocks.freelancers).not.toHaveBeenCalled();
  });

  it('demo-mode admin preview shows a live-data-only notice instead of fake users', async () => {
    h.state.signedIn = false;
    h.state.apiMode = 'demo';
    sessionStorage.setItem('briefready.guestSession', JSON.stringify({ id: 'local-g1', name: 'Guest g1', email: null, role: 'client', isGuest: true, isLocal: true }));
    localStorage.setItem('briefready.viewRole', 'admin');
    mount('/admin/clients');
    await screen.findByText('Live data only', undefined, T);
    expect(mocks.clients).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole('link', { name: /View client/ })).toBeNull());
  });
});

void ADMIN_ID;
