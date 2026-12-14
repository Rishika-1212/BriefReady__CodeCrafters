import { describe, expect, it, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MilestonePanel } from '../src/features/milestones/MilestonePanel';
import { ToastProvider } from '../src/components/ui/Toast';
import { api } from '../src/lib/api';
import type { ProjectServer, Review } from '../src/types';

vi.mock('../src/context/AuthContext', () => ({
  useAuth: () => ({
    user: { id: 'client-1', name: 'Client User', email: 'c@example.com', role: 'client', guest: false },
    viewRole: 'client',
  }),
}));

const baseServer: ProjectServer = {
  id: 'srv-1',
  ticket_id: 'tkt-1',
  title: 'Test Server',
  client_id: 'client-1',
  freelancer_id: 'free-1',
  status: 'completed',
  milestones: [
    {
      id: 'ms-1',
      server_id: 'srv-1',
      title: 'Deliverable 1',
      amount: 1000,
      status: 'accepted',
      revision_count: 0,
      max_revisions: 2,
    },
  ],
};

function renderPanel(server: ProjectServer = baseServer) {
  return render(
    <ToastProvider>
      <MilestonePanel server={server} onChange={vi.fn()} />
    </ToastProvider>
  );
}

describe('MilestonePanel review loading', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('loads and displays reviews successfully', async () => {
    const reviews: Review[] = [
      {
        id: 'rev-1',
        server_id: 'srv-1',
        reviewer_id: 'free-1',
        reviewer_name: 'Freelancer One',
        rating: 5,
        comment: 'Great client!',
        counts_for_ranking: true,
      },
    ];
    vi.spyOn(api.reviews, 'list').mockResolvedValueOnce(reviews);

    renderPanel();

    expect(await screen.findByText('Freelancer One')).toBeTruthy();
    expect(screen.getByText('Great client!')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('displays non-blocking error on API failure while keeping milestones usable, and clears error on retry', async () => {
    const listSpy = vi
      .spyOn(api.reviews, 'list')
      .mockRejectedValueOnce(new Error('Network timeout'))
      .mockResolvedValueOnce([]);

    renderPanel();

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Network timeout');
    expect(screen.getByText('Deliverable 1')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));

    await waitFor(() => {
      expect(screen.queryByRole('alert')).toBeNull();
    });
    expect(listSpy).toHaveBeenCalledTimes(2);
    expect(screen.getByText(/No reviews yet/i)).toBeTruthy();
  });

  it('ignores stale responses after unmount or server ID change', async () => {
    let resolveFirst!: (val: Review[]) => void;
    const firstPromise = new Promise<Review[]>((res) => {
      resolveFirst = res;
    });

    const listSpy = vi
      .spyOn(api.reviews, 'list')
      .mockReturnValueOnce(firstPromise)
      .mockResolvedValueOnce([
        {
          id: 'rev-2',
          server_id: 'srv-2',
          reviewer_id: 'free-2',
          reviewer_name: 'New Server Reviewer',
          rating: 4,
          comment: 'Fresh review',
          counts_for_ranking: true,
        },
      ]);

    const { rerender } = render(
      <ToastProvider>
        <MilestonePanel server={baseServer} onChange={vi.fn()} />
      </ToastProvider>
    );

    rerender(
      <ToastProvider>
        <MilestonePanel server={{ ...baseServer, id: 'srv-2' }} onChange={vi.fn()} />
      </ToastProvider>
    );

    expect(await screen.findByText('New Server Reviewer')).toBeTruthy();

    resolveFirst([
      {
        id: 'rev-old',
        server_id: 'srv-1',
        reviewer_id: 'free-1',
        reviewer_name: 'Stale Reviewer',
        rating: 1,
        comment: 'Should not appear',
        counts_for_ranking: true,
      },
    ]);

    await waitFor(() => {
      expect(listSpy).toHaveBeenCalledTimes(2);
    });
    expect(screen.queryByText('Stale Reviewer')).toBeNull();
    expect(screen.getByText('New Server Reviewer')).toBeTruthy();
  });
});
