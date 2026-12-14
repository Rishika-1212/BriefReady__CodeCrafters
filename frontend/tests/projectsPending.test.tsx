import { ToastProvider } from '../src/components/ui/Toast';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import ProjectsPage from '../src/features/brief/ProjectsPage';
import { api } from '../src/lib/api';
import type { Proposal, Ticket } from '../src/types';

const openTicket: Ticket = {
  id: 'tkt-1',
  brief_id: 'brief-1',
  title: 'Mobile App Redesign',
  status: 'open',
  skills: ['UI/UX'],
  budget_min: 10000,
  budget_max: 20000,
  deadline: '2026-12-31',
  created_at: '2026-01-01T00:00:00.000Z',
} as Ticket;

const pendingProposal: Proposal = {
  id: 'prop-1',
  ticket_id: 'tkt-1',
  freelancer_id: 'free-1',
  freelancer_name: 'Maya Designer',
  price: 15000,
  timeline_days: 10,
  note: 'Ready to start.',
  status: 'accepted_pending_confirmation',
  accepted_at: new Date().toISOString(),
  confirmation_expires_at: new Date(Date.now() + 72 * 3_600_000).toISOString(),
  created_at: '2026-01-01T00:00:00.000Z',
} as Proposal;

describe('ProjectsPage persisted pending projects', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(api.briefs, 'list').mockResolvedValue([]);
  });

  it('displays persisted pending project from backend tickets and proposals', async () => {
    vi.spyOn(api.tickets, 'list').mockResolvedValueOnce([openTicket]);
    vi.spyOn(api.tickets, 'proposals').mockResolvedValueOnce([pendingProposal]);

    render(
      <MemoryRouter>
        <ToastProvider>
          <ProjectsPage />
        </ToastProvider>
      </MemoryRouter>,
    );

    expect(await screen.findByText('Awaiting Freelancer Confirmation')).toBeTruthy();
    expect(screen.getByText('Mobile App Redesign')).toBeTruthy();
    expect(screen.getByText('Maya Designer')).toBeTruthy();
    expect(screen.getByText(/₹15,000/)).toBeTruthy();
    expect(screen.getByText(/10 days/)).toBeTruthy();
    expect(screen.getByText(/Read-only preview/i)).toBeTruthy();
  });

  it('does not show pending section when proposal is declined or expired', async () => {
    vi.spyOn(api.tickets, 'list').mockResolvedValueOnce([openTicket]);
    vi.spyOn(api.tickets, 'proposals').mockResolvedValueOnce([
      { ...pendingProposal, status: 'expired' },
    ]);

    render(
      <MemoryRouter>
        <ToastProvider>
          <ProjectsPage />
        </ToastProvider>
      </MemoryRouter>,
    );

    expect(await screen.findByText('No projects yet')).toBeTruthy();
    expect(screen.queryByText('Awaiting Freelancer Confirmation')).toBeNull();
  });

  it('shows error and recovers on retry when pending projects fail to load', async () => {
    const mineSpy = vi
      .spyOn(api.tickets, 'list')
      .mockRejectedValueOnce(new Error('Network error'))
      .mockResolvedValueOnce([openTicket]);
    vi.spyOn(api.tickets, 'proposals').mockResolvedValueOnce([pendingProposal]);

    render(
      <MemoryRouter>
        <ToastProvider>
          <ProjectsPage />
        </ToastProvider>
      </MemoryRouter>,
    );

    expect(await screen.findByText('Network error')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Retry|Try again/i }));

    expect(await screen.findByText('Mobile App Redesign')).toBeTruthy();
    expect(mineSpy).toHaveBeenCalledTimes(2);
  });
});
