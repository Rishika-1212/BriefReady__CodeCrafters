import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import BriefHome from '../src/features/brief/BriefHome';
import { PublishTicketModal } from '../src/features/tickets/PublishTicketModal';
import { ToastProvider } from '../src/components/ui/Toast';
import { api } from '../src/lib/api';
import type { Brief, Ticket } from '../src/types';

vi.mock('../src/context/AuthContext', () => ({
  useAuth: () => ({
    user: { id: 'client-1', name: 'Client User', email: 'c@example.com', role: 'client', isGuest: false, isLocal: true },
    viewRole: 'client',
  }),
}));

function makeBrief(overrides: Partial<Brief> = {}): Brief {
  return {
    id: 'brief-1',
    title: 'Landing Page Brief',
    raw_text: 'Build a responsive landing page with contact form.',
    // The ticket form no longer invents a default budget, so the brief states one.
    original_text: 'Build a responsive landing page with contact form. Budget: Rs 40,000 to Rs 80,000.',
    replies: [],
    status: 'analysed',
    readiness_score: 82,
    items: [],
    deliverables: [],
    change_requests: [],
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
    ...overrides,
  } as Brief;
}

describe('Client brief workflow', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(api.briefs, 'list').mockResolvedValue([]);
  });

  it('submits description to NLP API and navigates on success', async () => {
    const brief = makeBrief();
    const analyzeSpy = vi.spyOn(api.briefs, 'analyze').mockResolvedValueOnce(brief);

    render(
      <MemoryRouter initialEntries={['/']}>
        <ToastProvider>
          <Routes>
            <Route path="/" element={<BriefHome />} />
            <Route path="/brief/:id" element={<div>Analysed Brief Page</div>} />
          </Routes>
        </ToastProvider>
      </MemoryRouter>,
    );

    const textarea = screen.getByRole('textbox');
    fireEvent.change(textarea, {
      target: { value: 'Build a responsive marketing landing page with contact form and analytics.' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Analy[sz]e/i }));

    await waitFor(() => {
      expect(analyzeSpy).toHaveBeenCalledTimes(1);
    });
    expect(await screen.findByText('Analysed Brief Page')).toBeTruthy();
  });

  it('displays error and stays on page when NLP analysis fails', async () => {
    vi.spyOn(api.briefs, 'analyze').mockRejectedValueOnce(new Error('NLP service unavailable'));

    render(
      <MemoryRouter initialEntries={['/']}>
        <ToastProvider>
          <Routes>
            <Route path="/" element={<BriefHome />} />
            <Route path="/brief/:id" element={<div>Analysed Brief Page</div>} />
          </Routes>
        </ToastProvider>
      </MemoryRouter>,
    );

    const textarea = screen.getByRole('textbox');
    fireEvent.change(textarea, {
      target: { value: 'Build a responsive marketing landing page with contact form and analytics.' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Analy[sz]e/i }));

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('NLP service unavailable');
    expect(screen.queryByText('Analysed Brief Page')).toBeNull();
  });

  it('validates required fields before publishing a ticket', async () => {
    const createSpy = vi.spyOn(api.tickets, 'create');
    const onDone = vi.fn();

    render(
      <ToastProvider>
        <PublishTicketModal open={true} onClose={vi.fn()} brief={makeBrief()} onDone={onDone} />
      </ToastProvider>,
    );

    const minInput = screen.getByLabelText(/Budget minimum/i);
    fireEvent.change(minInput, { target: { value: '0' } });
    fireEvent.click(screen.getByRole('button', { name: /Publish ticket/i }));

    expect(await screen.findByText(/Enter a minimum budget/i)).toBeTruthy();
    expect(createSpy).not.toHaveBeenCalled();
    expect(onDone).not.toHaveBeenCalled();
  });

  it('publishes ticket on success and shows inline error on failure without duplicate submits', async () => {
    let rejectFirst!: (err: Error) => void;
    const firstCall = new Promise<Ticket>((_, rej) => {
      rejectFirst = rej;
    });
    const createdTicket = { id: 'tkt-1', brief_id: 'brief-1', status: 'open' } as Ticket;
    const createSpy = vi
      .spyOn(api.tickets, 'create')
      .mockReturnValueOnce(firstCall)
      .mockResolvedValueOnce(createdTicket);
    const onDone = vi.fn();

    render(
      <ToastProvider>
        <PublishTicketModal open={true} onClose={vi.fn()} brief={makeBrief({ original_text: 'Landing page with contact form. Budget ₹40,000.' })} onDone={onDone} />
      </ToastProvider>,
    );

    const publishBtn = screen.getByRole('button', { name: /Publish ticket/i });
    fireEvent.click(publishBtn);
    fireEvent.click(publishBtn);
    expect(createSpy).toHaveBeenCalledTimes(1);

    rejectFirst(new Error('Backend validation failed'));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Backend validation failed');
    expect(onDone).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: /Publish ticket/i }));
    await waitFor(() => {
      expect(onDone).toHaveBeenCalledWith(createdTicket, true);
    });
  });
});
