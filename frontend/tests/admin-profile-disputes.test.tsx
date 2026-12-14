import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const CLIENT = 'aaaaaaaa-0000-0000-0000-000000000001';
const FREELANCER = 'bbbbbbbb-0000-0000-0000-000000000002';
const T_OPEN = 'cccccccc-0000-0000-0000-00000000000a';
const T_DONE = 'cccccccc-0000-0000-0000-00000000000b';
const now = '2026-12-01T10:00:00Z';

const h = vi.hoisted(() => {
  const state = { profileRole: 'admin' as string };
  const user = { id: '11111111-2222-3333-4444-555555555555', email: 'admin@gmail.com', is_anonymous: false, user_metadata: {} };
  const supabase = {
    auth: {
      getSession: async () => ({ data: { session: { user } } }),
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

const mocks = vi.hoisted(() => ({ client: vi.fn(), freelancer: vi.fn() }));
vi.mock('../src/lib/api', async (importOriginal) => {
  const orig = await importOriginal<typeof import('../src/lib/api')>();
  return {
    ...orig,
    getApiMode: () => 'live',
    subscribeApiMode: () => () => undefined,
    api: { ...orig.api, admin: { ...orig.api.admin, ...mocks } },
  };
});

import App from '../src/App';
import { AuthProvider } from '../src/context/AuthContext';
import { ToastProvider } from '../src/components/ui/Toast';

const T = { timeout: 8000 };
const person = (id: string, name: string) => ({ id, name, email: `${name.split(' ')[0].toLowerCase()}@example.com`, avatar_url: null, created_at: now });

const openProject = { is_disputed: true, dispute_id: 'd1', dispute_status: 'open', dispute_reason: 'Freelancer says the client has gone silent.', dispute_resolution: null, dispute_raised_at: '2026-11-20T10:00:00Z', disputes_total: 1 };
const doneProject = { is_disputed: false, dispute_id: 'd2', dispute_status: 'resolved', dispute_reason: 'Delivery was late.', dispute_resolution: 'resume', dispute_raised_at: '2026-10-02T10:00:00Z', disputes_total: 2 };
const disputes = [
  { id: 'd1', ticket_id: T_OPEN, ticket_title: 'Billing system', status: 'open', resolution: null, reason: 'Freelancer says the client has gone silent.', created_at: '2026-11-20T10:00:00Z', raised_by_name: 'Rohan Waghmare', raised_by_role: 'freelancer', other_party_name: 'Priya Nair', direction: 'against_user' },
  { id: 'd2', ticket_id: T_DONE, ticket_title: 'Bakery site', status: 'resolved', resolution: 'resume', reason: 'Delivery was late.', created_at: '2026-10-02T10:00:00Z', resolved_at: '2026-10-05T10:00:00Z', raised_by_name: 'Priya Nair', raised_by_role: 'client', other_party_name: 'Rohan Waghmare', direction: 'raised_by_user' },
];
const reports = [
  { id: 'r1aaaaaa-0000-0000-0000-000000000000', direction: 'received', category: 'Report about a user', status: 'open', reason: 'Rude messages in chat.', created_at: now, reporter_name: 'Rohan Waghmare', reporter_role: 'freelancer', reported_name: 'Priya Nair', reported_role: 'client', ticket_id: null, ticket_title: null },
  { id: 'r2bbbbbb-0000-0000-0000-000000000000', direction: 'submitted', category: 'Report to the admin team', status: 'resolved', reason: 'Need help with a payment question.', created_at: now, reporter_name: 'Priya Nair', reporter_role: 'client', reported_name: 'BriefReady admin team', reported_role: null, ticket_id: T_OPEN, ticket_title: 'Billing system' },
];
const statsBase = { tickets_total: 2, tickets_posted: 2, tickets_draft: 0, tickets_open: 0, tickets_cancelled: 0, projects_total: 2, projects_active: 0, projects_completed: 1, disputes_count: 2 };

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  vi.clearAllMocks();
  h.state.profileRole = 'admin';
  mocks.client.mockResolvedValue({
    ...person(CLIENT, 'Priya Nair'),
    stats: { ...statsBase, projects_disputed: 2, disputes_open: 1, disputes_resolved: 1, reports_received: 1, reports_submitted: 1 },
    tickets: [
      { id: T_OPEN, title: 'Billing system', status: 'disputed', created_at: now, published_at: now, completed_at: null, budget_min: '1000', budget_max: '2000', agreed_price: '1500', proposals_count: 1, server_id: 's1', server_status: 'disputed', freelancer_id: FREELANCER, freelancer_name: 'Rohan Waghmare', client_name: 'Priya Nair', ...openProject },
      { id: T_DONE, title: 'Bakery site', status: 'completed', created_at: now, published_at: now, completed_at: now, budget_min: '1000', budget_max: '2000', agreed_price: '1500', proposals_count: 1, server_id: 's2', server_status: 'completed', freelancer_id: FREELANCER, freelancer_name: 'Rohan Waghmare', client_name: 'Priya Nair', ...doneProject },
    ],
    freelancers: [], disputes, reports,
  });
  mocks.freelancer.mockResolvedValue({
    ...person(FREELANCER, 'Rohan Waghmare'), has_freelancer_profile: true, headline: 'Dev', bio: null, skills: [], location: null, availability: null,
    portfolio_url: null, github_url: null, min_project_budget: null, max_project_budget: null, last_active_at: now,
    stats: { proposals_total: 1, proposals_pending: 0, proposals_accepted: 1, proposals_rejected: 0, proposals_withdrawn: 0, projects_total: 2, projects_active: 0, projects_completed: 1, projects_disputed: 2, disputes_open: 1, disputes_resolved: 1, reports_received: 0, reports_submitted: 1, rating: null, review_count: 0 },
    projects: [
      { server_id: 's1', ticket_id: T_OPEN, title: 'Billing system', server_status: 'disputed', ticket_status: 'disputed', agreed_price: '1500', client_id: CLIENT, client_name: 'Priya Nair', freelancer_id: FREELANCER, freelancer_name: 'Rohan Waghmare', created_at: now, completed_at: null, ...openProject },
      { server_id: 's2', ticket_id: T_DONE, title: 'Bakery site', server_status: 'completed', ticket_status: 'completed', agreed_price: '1500', client_id: CLIENT, client_name: 'Priya Nair', freelancer_id: FREELANCER, freelancer_name: 'Rohan Waghmare', created_at: now, completed_at: now, ...doneProject },
    ],
    proposals: [], clients: [], past_projects: [],
    disputes: disputes.map((d) => ({ ...d, direction: d.direction === 'against_user' ? 'raised_by_user' : 'against_user' })),
    reports: [{ ...reports[0], direction: 'submitted' }],
  });
});

function mount(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <ToastProvider><AuthProvider><App /></AuthProvider></ToastProvider>
    </MemoryRouter>,
  );
}

describe('Admin profile: dispute history', () => {
  it('client profile: distinct disputed count with open/resolved split, Disputed badge, dispute details', async () => {
    mount(`/admin/clients/${CLIENT}`);
    await screen.findByRole('heading', { name: 'Priya Nair' }, T);
    const tile = screen.getByText('Disputed', { selector: 'p' }).closest('div')!;
    expect(within(tile).getByText('2')).toBeTruthy();
    expect(within(tile).getByText('1 open · 1 resolved')).toBeTruthy();

    // disputed project: badge, reason, date, ids and both parties
    expect(screen.getAllByText('Disputed', { selector: 'span' }).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/Freelancer says the client has gone silent\./).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/Client: Priya Nair · Freelancer: Rohan Waghmare/).length).toBe(2);
    expect(screen.getAllByText('cccccccc').length).toBeGreaterThan(0);
    // resolved project is distinguished and shows its dispute count
    expect(screen.getByText('Dispute resolved')).toBeTruthy();
    expect(screen.getByText('2 disputes')).toBeTruthy();
    // dispute history says who raised what
    expect(screen.getByText('Raised against this user')).toBeTruthy();
    expect(screen.getByText('Raised by this user')).toBeTruthy();
  });

  it('client profile: general reports are a separate section, received vs submitted, and not counted as projects', async () => {
    mount(`/admin/clients/${CLIENT}`);
    await screen.findByRole('heading', { name: /Reports Involving This User/ }, T);
    expect(screen.getByText('Received (against this user)')).toBeTruthy();
    expect(screen.getByText('Submitted by this user')).toBeTruthy();
    expect(screen.getByText('Report to the admin team')).toBeTruthy();
    expect(screen.getByText(/Related project: Billing system/)).toBeTruthy();
    expect(screen.getByText(/No project associated/)).toBeTruthy();
    // the Disputed tile still counts only the two projects
    expect(within(screen.getByText('Disputed', { selector: 'p' }).closest('div')!).getByText('2')).toBeTruthy();
  });

  it('freelancer profile: same data through the freelancer relationships', async () => {
    mount(`/admin/freelancers/${FREELANCER}`);
    await screen.findByRole('heading', { name: 'Rohan Waghmare' }, T);
    const tile = screen.getByText('Disputed', { selector: 'p' }).closest('div')!;
    expect(within(tile).getByText('2')).toBeTruthy();
    expect(within(tile).getByText('1 open · 1 resolved')).toBeTruthy();
    expect(screen.getAllByText('Disputed', { selector: 'span' }).length).toBeGreaterThan(0);
    expect(screen.getByText('Dispute resolved')).toBeTruthy();
    expect(screen.getAllByText(/Client: Priya Nair · Freelancer: Rohan Waghmare/).length).toBe(2);
    expect(screen.getByRole('heading', { name: /Reports Involving This User/ })).toBeTruthy();
    expect(screen.getByText('Submitted by this user')).toBeTruthy();
  });

  it('users without disputes show zero and empty sections (older API responses without the new fields too)', async () => {
    mocks.client.mockResolvedValue({
      ...person(CLIENT, 'Priya Nair'),
      stats: { ...statsBase, disputes_count: 0, projects_disputed: 0 },
      tickets: [], freelancers: [], disputes: [],
    });
    mount(`/admin/clients/${CLIENT}`);
    await screen.findByRole('heading', { name: 'Priya Nair' }, T);
    const tile = screen.getByText('Disputed', { selector: 'p' }).closest('div')!;
    expect(within(tile).getByText('0')).toBeTruthy();
    expect(within(tile).queryByText(/open ·/)).toBeNull();
    expect(screen.getByText('No general reports submitted by or about this client.')).toBeTruthy();
  });
});
