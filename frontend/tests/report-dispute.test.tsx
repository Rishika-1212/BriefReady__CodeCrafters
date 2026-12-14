import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const USER_ID = '11111111-2222-3333-4444-555555555555';
const CLIENT = 'aaaaaaaa-0000-0000-0000-000000000001';
const TICKET = 'cccccccc-0000-0000-0000-000000000003';
const REASON = 'The client has not responded for two weeks and the milestone is blocked.';

const h = vi.hoisted(() => {
  const state = { profileRole: 'freelancer' as string, apiMode: 'live' as 'live' | 'demo' };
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

const mocks = vi.hoisted(() => ({
  people: vi.fn(), projects: vi.fn(), submit: vi.fn(), mine: vi.fn(),
  disputes: vi.fn(), reviewReport: vi.fn(), resolveDispute: vi.fn(),
}));

vi.mock('../src/lib/api', async (importOriginal) => {
  const orig = await importOriginal<typeof import('../src/lib/api')>();
  return {
    ...orig,
    getApiMode: () => h.state.apiMode,
    subscribeApiMode: () => () => undefined,
    api: {
      ...orig.api,
      reports: { people: mocks.people, projects: mocks.projects, submit: mocks.submit, mine: mocks.mine },
      admin: { ...orig.api.admin, disputes: mocks.disputes, reviewReport: mocks.reviewReport, resolveDispute: mocks.resolveDispute },
    },
  };
});

import App from '../src/App';
import { AuthProvider } from '../src/context/AuthContext';
import { ToastProvider } from '../src/components/ui/Toast';

const T = { timeout: 8000 };
const now = '2026-12-01T10:00:00Z';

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
  h.state.profileRole = 'freelancer';
  h.state.apiMode = 'live';
  mocks.people.mockResolvedValue([{ id: CLIENT, name: 'Priya Nair', role: 'client', email_hint: 'p***@example.com' }]);
  mocks.projects.mockResolvedValue([{ id: TICKET, title: 'Dance academy billing system', status: 'in_progress', counterpart_id: CLIENT, counterpart_name: 'Priya Nair' }]);
  mocks.submit.mockResolvedValue({ id: 'r1', reported_target: 'user', reason: REASON, status: 'open', created_at: now });
  mocks.mine.mockResolvedValue([]);
});

async function choosePerson(name: RegExp | string, query = 'priya') {
  const box = await screen.findByRole('combobox', { name: 'Person to report' }, T);
  fireEvent.focus(box);
  fireEvent.change(box, { target: { value: query } });
  fireEvent.mouseDown(await screen.findByRole('option', { name }, T));
}

describe('Report Dispute (client and freelancer)', () => {
  const navLabels = (nav: HTMLElement) => within(nav).getAllByRole('link').map((a) => a.textContent);

  it('sidebar shows Report Dispute right after Active Servers and before Settings (freelancer)', async () => {
    mount('/');
    const nav = await screen.findByRole('navigation', { name: 'Primary' }, T);
    await waitFor(() => expect(navLabels(nav)).toEqual(['Overview', 'Find Work', 'Workspace', 'Active Servers', 'Report Dispute', 'Warnings', 'Settings']), T);
  });

  it('client sidebar also has Report Dispute, below Project Servers and above Settings', async () => {
    h.state.profileRole = 'client';
    mount('/');
    const nav = await screen.findByRole('navigation', { name: 'Primary' }, T);
    await waitFor(() => expect(navLabels(nav)).toContain('Report Dispute'), T);
    const labels = navLabels(nav);
    expect(labels.indexOf('Report Dispute')).toBe(labels.indexOf('Project Servers') + 1);
    expect(labels.indexOf('Report Dispute')).toBeLessThan(labels.indexOf('Settings'));
  });

  it('freelancer reports a client with a project: validates, then sends the real ids', async () => {
    mount('/report-dispute');
    await choosePerson(/Priya Nair/);
    expect(mocks.people).toHaveBeenCalled();
    await waitFor(() => expect(mocks.projects).toHaveBeenLastCalledWith(CLIENT), T);

    // project defaults to None and is optional
    const project = screen.getByRole('combobox', { name: 'Project' }) as HTMLInputElement;
    expect(project.placeholder).toBe('None');
    fireEvent.focus(project);
    fireEvent.mouseDown(await screen.findByRole('option', { name: /Dance academy billing system/ }, T));

    // too short -> inline error and nothing is sent
    fireEvent.change(screen.getByLabelText('Describe the issue'), { target: { value: 'too short' } });
    fireEvent.click(screen.getByRole('button', { name: 'Submit Dispute' }));
    await screen.findByText(/at least 20 characters/, undefined, T);
    expect(mocks.submit).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('Describe the issue'), { target: { value: REASON } });
    fireEvent.click(screen.getByRole('button', { name: 'Submit Dispute' }));
    await waitFor(() => expect(mocks.submit).toHaveBeenCalledTimes(1), T);
    expect(mocks.submit).toHaveBeenCalledWith({ target_type: 'user', reported_user_id: CLIENT, ticket_id: TICKET, reason: REASON });
    await screen.findByText('Your report was sent to the admin team.', undefined, T);
    expect((screen.getByLabelText('Describe the issue') as HTMLTextAreaElement).value).toBe('');
  });

  it('reporting without selecting a project sends ticket_id null; Admin target sends no user id', async () => {
    mount('/report-dispute');
    await choosePerson(/Priya Nair/);
    fireEvent.change(screen.getByLabelText('Describe the issue'), { target: { value: REASON } });
    fireEvent.click(screen.getByRole('button', { name: 'Submit Dispute' }));
    await waitFor(() => expect(mocks.submit).toHaveBeenLastCalledWith({ target_type: 'user', reported_user_id: CLIENT, ticket_id: null, reason: REASON }), T);

    await choosePerson(/Admin \(BriefReady team\)/, 'adm');
    await waitFor(() => expect(mocks.projects).toHaveBeenLastCalledWith(null), T);
    fireEvent.change(screen.getByLabelText('Describe the issue'), { target: { value: REASON } });
    fireEvent.click(screen.getByRole('button', { name: 'Submit Dispute' }));
    await waitFor(() => expect(mocks.submit).toHaveBeenLastCalledWith({ target_type: 'admin', reported_user_id: null, ticket_id: null, reason: REASON }), T);
  });

  it('requires a person before submitting, and shows server errors without clearing the form', async () => {
    mount('/report-dispute');
    await screen.findByRole('combobox', { name: 'Person to report' }, T);
    fireEvent.change(screen.getByLabelText('Describe the issue'), { target: { value: REASON } });
    fireEvent.click(screen.getByRole('button', { name: 'Submit Dispute' }));
    await screen.findByText('Select who you are reporting.', undefined, T);
    expect(mocks.submit).not.toHaveBeenCalled();

    await choosePerson(/Priya Nair/);
    mocks.submit.mockRejectedValueOnce(new Error("That project isn't one of yours"));
    fireEvent.click(screen.getByRole('button', { name: 'Submit Dispute' }));
    await screen.findByText("That project isn't one of yours", undefined, T);
    expect((screen.getByLabelText('Describe the issue') as HTMLTextAreaElement).value).toBe(REASON);
  });

  it('client searches freelancers (opposite role) with the same form', async () => {
    h.state.profileRole = 'client';
    mocks.people.mockResolvedValue([{ id: 'ff', name: 'Rohan Waghmare', role: 'freelancer', email_hint: 'r***@example.com' }]);
    mount('/report-dispute');
    const box = await screen.findByRole('combobox', { name: 'Person to report' }, T);
    expect((box as HTMLInputElement).placeholder).toMatch(/Search freelancers/);
    fireEvent.focus(box);
    await screen.findByRole('option', { name: /Rohan Waghmare/ }, T);
  });

  it('lists your own reports with their status', async () => {
    mocks.mine.mockResolvedValue([{ id: 'r9', reported_target: 'admin', reported_user_id: null, reported_name: 'BriefReady admin team', reported_role: null, ticket_id: null, ticket_title: null, reason: REASON, status: 'under_review', created_at: now }]);
    mount('/report-dispute');
    await screen.findByText('Under review', undefined, T);
    expect(screen.getByText(/No project associated/)).toBeTruthy();
  });

  it('demo mode explains reports need the live backend and never calls the API', async () => {
    h.state.apiMode = 'demo';
    mount('/report-dispute');
    await screen.findByText('Live data only', undefined, T);
    expect(mocks.submit).not.toHaveBeenCalled();
  });
});

describe('Admin queue shows project disputes and general reports', () => {
  const project = { id: 'p1', kind: 'project', ticket_id: TICKET, ticket_title: 'Dance academy billing system', server_id: null, raised_by: CLIENT, reason: 'Milestone 2 was never delivered.', status: 'open', resolution: null, resolution_note: null, resolved_by: null, resolved_at: null, created_at: now, reporter_name: 'Priya Nair', reporter_role: 'client', reported_name: 'Rohan Waghmare', reported_role: 'freelancer' };
  const general = { id: 'g1', kind: 'general', ticket_id: null, ticket_title: null, server_id: null, raised_by: USER_ID, reason: REASON, status: 'open', resolution: null, resolution_note: null, resolved_by: null, resolved_at: null, created_at: now, reporter_name: 'Rohan Waghmare', reporter_role: 'freelancer', reported_target: 'user', reported_name: 'Priya Nair', reported_role: 'client', admin_notes: null };

  beforeEach(() => {
    h.state.profileRole = 'admin';
    mocks.disputes.mockResolvedValue([general, project]);
    mocks.reviewReport.mockResolvedValue({ ...general, status: 'resolved' });
  });

  it('renders both kinds with names, roles and "No project associated"', async () => {
    mount('/admin/disputes');
    await screen.findByText('General Report', undefined, T);
    expect(screen.getByText('Project Dispute')).toBeTruthy();
    expect(screen.getByText(/Project: No project associated/)).toBeTruthy();
    expect(screen.getByText(/Project: Dance academy billing system/)).toBeTruthy();
    expect(screen.getAllByText(/\(Freelancer\)/).length).toBeGreaterThan(0);
    // project disputes keep their Resolve action; general reports get Review
    expect(screen.getAllByRole('button', { name: 'Resolve' })).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: 'Review' })).toHaveLength(1);
  });

  it('admin reviews a general report: notes + resolve go to the report endpoint, not the project one', async () => {
    mount('/admin/disputes');
    fireEvent.click(await screen.findByRole('button', { name: 'Review' }, T));
    fireEvent.change(await screen.findByLabelText('Internal notes', undefined, T), { target: { value: 'Spoke to both parties' } });
    fireEvent.click(screen.getByRole('button', { name: 'Mark under review' }));
    await waitFor(() => expect(mocks.reviewReport).toHaveBeenCalledWith('g1', { status: 'under_review', admin_notes: 'Spoke to both parties' }), T);

    fireEvent.click(await screen.findByRole('button', { name: 'Review' }, T));
    fireEvent.click(await screen.findByRole('button', { name: 'Dismiss' }, T));
    await waitFor(() => expect(mocks.reviewReport).toHaveBeenLastCalledWith('g1', { status: 'dismissed', admin_notes: '' }), T);
    expect(mocks.resolveDispute).not.toHaveBeenCalled();
  });
});
