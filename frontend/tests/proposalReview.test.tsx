import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { ProposalReviewModal } from '../src/features/tickets/ProposalReviewModal';
import { ToastProvider } from '../src/components/ui/Toast';
import { api } from '../src/lib/api';
import type { ProjectServer, Proposal, Ticket } from '../src/types';

const baseTicket: Ticket = {
  id: 'tkt-1',
  brief_id: 'brief-1',
  title: 'Marketing Site',
  status: 'open',
  skills: ['React'],
  budget_min: 5000,
  budget_max: 10000,
  deadline: '2026-12-31',
  created_at: '2026-01-01T00:00:00.000Z',
} as Ticket;

function makeProposal(overrides: Partial<Proposal> = {}): Proposal {
  return {
    id: 'prop-1',
    ticket_id: 'tkt-1',
    freelancer_id: 'free-1',
    freelancer_name: 'Alice Dev',
    price: 7500,
    timeline_days: 7,
    note: 'I can deliver this cleanly.',
    status: 'pending',
    created_at: '2026-01-01T00:00:00.000Z',
    ...overrides,
  } as Proposal;
}

function renderModal(onAccepted = vi.fn(), onClose = vi.fn()) {
  return render(
    <MemoryRouter initialEntries={['/tickets']}>
      <ToastProvider>
        <Routes>
          <Route
            path="/tickets"
            element={<ProposalReviewModal ticket={baseTicket} onClose={onClose} onAccepted={onAccepted} />}
          />
          <Route path="/servers/:id" element={<div>Server Workspace</div>} />
        </Routes>
      </ToastProvider>
    </MemoryRouter>,
  );
}

describe('ProposalReviewModal', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('loads and displays proposals, and shows empty state when none exist', async () => {
    vi.spyOn(api.tickets, 'proposals').mockResolvedValueOnce([]);
    renderModal();
    expect(await screen.findByText('No proposals yet')).toBeTruthy();
  });

  it('shows error on load failure and recovers on retry', async () => {
    const spy = vi
      .spyOn(api.tickets, 'proposals')
      .mockRejectedValueOnce(new Error('Failed to load proposals'))
      .mockResolvedValueOnce([makeProposal()]);

    renderModal();

    expect(await screen.findByText('Failed to load proposals')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Retry|Try again/i }));

    expect(await screen.findByText('Alice Dev')).toBeTruthy();
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it('does not allow accepting withdrawn or rejected proposals', async () => {
    vi.spyOn(api.tickets, 'proposals').mockResolvedValueOnce([
      makeProposal({ id: 'prop-rej', freelancer_name: 'Rejected Dev', status: 'rejected' }),
      makeProposal({ id: 'prop-wd', freelancer_name: 'Withdrawn Dev', status: 'withdrawn' as Proposal['status'] }),
    ]);

    renderModal();

    expect(await screen.findByText('Rejected Dev')).toBeTruthy();
    expect(screen.getByText('Withdrawn Dev')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Accept Proposal' })).toBeNull();
  });

  it('prevents duplicate acceptance, shows error on failure, and navigates on success', async () => {
    vi.spyOn(api.tickets, 'proposals').mockResolvedValueOnce([makeProposal()]);

    let rejectFirst!: (err: Error) => void;
    const firstAccept = new Promise<ProjectServer | null>((_, rej) => {
      rejectFirst = rej;
    });

    const acceptSpy = vi
      .spyOn(api.tickets, 'acceptProposal')
      .mockReturnValueOnce(firstAccept)
      .mockResolvedValueOnce({ id: 'srv-1' } as ProjectServer);

    const onAccepted = vi.fn();
    const onClose = vi.fn();
    renderModal(onAccepted, onClose);

    const acceptBtn = await screen.findByRole('button', { name: 'Accept Proposal' });
    fireEvent.click(acceptBtn);
    fireEvent.click(acceptBtn);
    expect(acceptSpy).toHaveBeenCalledTimes(1);

    rejectFirst(new Error('Proposal already accepted'));
    expect((await screen.findAllByText('Proposal already accepted')).length).toBeGreaterThan(0);
    expect(onAccepted).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Accept Proposal' }));
    await waitFor(() => {
      expect(onAccepted).toHaveBeenCalledTimes(1);
    });
    expect(await screen.findByText('Server Workspace')).toBeTruthy();
  });

  it('shows awaiting freelancer confirmation when client accepts without immediate server', async () => {
    vi.spyOn(api.tickets, 'proposals')
      .mockResolvedValueOnce([makeProposal()])
      .mockResolvedValueOnce([makeProposal({ status: 'accepted_pending_confirmation' as Proposal['status'] })]);
    vi.spyOn(api.tickets, 'acceptProposal').mockResolvedValueOnce(null);

    const onAccepted = vi.fn();
    renderModal(onAccepted);

    fireEvent.click(await screen.findByRole('button', { name: 'Accept Proposal' }));

    expect(await screen.findByText(/Waiting for freelancer confirmation/)).toBeTruthy();
    expect(screen.queryByText('Server Workspace')).toBeNull();
    expect(onAccepted).toHaveBeenCalledTimes(1);
  });
});
