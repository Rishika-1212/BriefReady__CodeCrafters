import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const REPORTED = 'aaaaaaaa-0000-0000-0000-000000000001';
const REPORTER = 'bbbbbbbb-0000-0000-0000-000000000002';
const REPORT = 'cccccccc-0000-0000-0000-000000000003';
const now = '2026-12-01T10:00:00Z';

const h = vi.hoisted(() => {
  const state = { profileRole: 'admin' as string };
  const user = { id: '11111111-2222-3333-4444-555555555555', email: 'me@example.com', is_anonymous: false, user_metadata: {} };
  const supabase = {
    auth: {
      getSession: async () => ({ data: { session: { user: { ...user, user_metadata: { role: state.profileRole } } } } }),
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

const mocks = vi.hoisted(() => ({ disputes: vi.fn(), issueWarning: vi.fn(), warnings: vi.fn(), mine: vi.fn(), markRead: vi.fn() }));
vi.mock('../src/lib/api', async (importOriginal) => {
  const orig = await importOriginal<typeof import('../src/lib/api')>();
  return {
    ...orig,
    getApiMode: () => 'live',
    subscribeApiMode: () => () => undefined,
    api: {
      ...orig.api,
      admin: { ...orig.api.admin, disputes: mocks.disputes, issueWarning: mocks.issueWarning, warnings: mocks.warnings },
      warnings: { mine: mocks.mine, markRead: mocks.markRead },
    },
  };
});

import App from '../src/App';
import { AuthProvider } from '../src/context/AuthContext';
import { ToastProvider } from '../src/components/ui/Toast';

const T = { timeout: 8000 };
const REASON = 'The freelancer keeps asking for extra payment beyond what we agreed in the proposal.';
const general = (over = {}) => ({
  id: REPORT, kind: 'general', ticket_id: null, ticket_title: null, server_id: null, raised_by: REPORTER, reason: REASON, status: 'open',
  reporter_name: 'Priya Nair', reporter_role: 'client', reported_target: 'user', reported_user_id: REPORTED, reported_name: 'Rohan Waghmare', reported_role: 'freelancer',
  resolution: null, resolution_note: null, resolved_by: null, resolved_at: null, created_at: now, ...over,
});
const adminWarning = { id: 'w1', user_id: REPORTED, user_name: 'Rohan Waghmare', user_role: 'freelancer', report_id: REPORT, dispute_id: null, source_kind: 'general', ticket_id: null, ticket_title: null, issued_by: 'a', issued_by_name: 'Admin Ann', title: 'Notice regarding payment requests', message: 'x'.repeat(30), admin_note: null, is_read: false, created_at: now, read_at: null };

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
  vi.clearAllMocks();
  h.state.profileRole = 'admin';
  mocks.disputes.mockResolvedValue([general()]);
  mocks.issueWarning.mockResolvedValue(adminWarning);
  mocks.warnings.mockResolvedValue([adminWarning]);
  mocks.mine.mockResolvedValue([]);
});

describe('Admin: Issue Warning', () => {
  it('opens a modal naming the REPORTED user, prefilled from the report, and sends only after confirmation', async () => {
    mount('/admin/disputes');
    fireEvent.click(await screen.findByRole('button', { name: /Issue Warning/ }, T));
    const dialog = await screen.findByRole('dialog', { name: 'Issue Warning' });
    expect(within(dialog).getByText('To Rohan Waghmare (Freelancer)')).toBeTruthy(); // never the reporter
    expect(within(dialog).queryByText(/Priya Nair/)).toBeNull();
    // payment report -> payment template preselected and editable
    const message = within(dialog).getByLabelText('Warning message') as HTMLTextAreaElement;
    expect(message.value).toMatch(/additional payments/);
    fireEvent.change(message, { target: { value: `${message.value} Please reply within 3 days.` } });

    fireEvent.click(within(dialog).getByRole('button', { name: 'Send Warning' }));
    expect(mocks.issueWarning).not.toHaveBeenCalled(); // confirmation step first
    expect(within(dialog).getByText(/will be delivered to/)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm and send' }));

    await waitFor(() => expect(mocks.issueWarning).toHaveBeenCalledTimes(1));
    const [input, key] = mocks.issueWarning.mock.calls[0];
    expect(input).toMatchObject({ report_id: REPORT, user_id: REPORTED });
    expect(input.message).toMatch(/within 3 days/);
    expect(input).not.toHaveProperty('issued_by');
    expect(String(key)).toMatch(/^warn-/);
  });

  it('shows no Issue Warning action for a report to the admin team or a user-less report', async () => {
    mocks.disputes.mockResolvedValue([
      general({ id: 'r-admin', reported_target: 'admin', reported_user_id: null, reported_name: 'BriefReady admin team', reported_role: null }),
    ]);
    mount('/admin/disputes');
    await screen.findByText('General Report', undefined, T);
    expect(screen.queryByRole('button', { name: /Issue Warning/ })).toBeNull();
  });

  it('keeps the modal open and shows the server error if sending fails', async () => {
    mocks.issueWarning.mockRejectedValueOnce(new Error('The selected user is not the reported user of this report'));
    mount('/admin/disputes');
    fireEvent.click(await screen.findByRole('button', { name: /Issue Warning/ }, T));
    const dialog = await screen.findByRole('dialog', { name: 'Issue Warning' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Send Warning' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm and send' }));
    await within(dialog).findByText(/not the reported user/, undefined, T);
  });

  it('warning history page lists recipient, issuer and read state', async () => {
    mount('/admin/warnings');
    await screen.findByRole('heading', { name: 'Warning History' }, T);
    await screen.findByText('Notice regarding payment requests', undefined, T);
    expect(screen.getByText('Unread')).toBeTruthy();
    expect(screen.getByText(/Issued by Admin Ann/)).toBeTruthy();
    expect(screen.getByText('Rohan Waghmare')).toBeTruthy();
  });
});

describe('Recipient: warnings inbox', () => {
  const mine = (over = {}) => ({ id: 'w1', title: 'Notice regarding payment requests', message: 'Please follow the agreed proposal for all payments.', is_read: false, created_at: now, read_at: null, reference: 'Report #cccccccc', ticket_id: null, ticket_title: 'Gym app', ...over });

  it('shows an unread badge, the warning, and marks it read', async () => {
    h.state.profileRole = 'freelancer';
    mocks.mine.mockResolvedValue([mine()]);
    mocks.markRead.mockImplementation(async () => {
      mocks.mine.mockResolvedValue([mine({ is_read: true, read_at: now })]);
      return mine({ is_read: true });
    });
    mount('/warnings');
    await screen.findByRole('heading', { name: /Warnings & Notifications/ }, T);
    await screen.findByText('Notice regarding payment requests', undefined, T);
    expect(screen.getByText(/Ref: Report #cccccccc/)).toBeTruthy();
    expect(screen.getByText(/Related project: Gym app/)).toBeTruthy();
    expect((await screen.findAllByLabelText('1 unread warnings', undefined, T)).length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole('button', { name: 'Mark as read' }));
    await waitFor(() => expect(mocks.markRead).toHaveBeenCalledWith('w1'));
    await screen.findByText('Read', { selector: 'span' }, T);
    await waitFor(() => expect(screen.queryByLabelText('1 unread warnings')).toBeNull());
  });

  it('empty inbox', async () => {
    h.state.profileRole = 'client';
    mount('/warnings');
    await screen.findByText('No warnings', undefined, T);
  });

  it('admins cannot open the user inbox', async () => {
    mount('/warnings');
    await screen.findByRole('heading', { name: 'Dispute Resolution' }, T);
  });
});
