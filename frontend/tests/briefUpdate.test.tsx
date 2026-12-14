import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import AnalysisResult from '../src/features/brief/AnalysisResult';
import { ToastProvider } from '../src/components/ui/Toast';
import { api } from '../src/lib/api';
import type { Brief } from '../src/types';

function makeBrief(overrides: Partial<Brief> = {}): Brief {
  return {
    id: 'brief-1',
    title: 'Original Brief Title',
    raw_text: 'Build a landing page with responsive layout.',
    original_text: 'Build a landing page with responsive layout.',
    replies: [],
    status: 'analysed',
    readiness_score: 78,
    items: [
      {
        id: 'item-1',
        category: 'scope',
        label: 'Landing page',
        status: 'clear',
        evidence: 'Build a landing page',
        impact: 10,
      },
    ],
    deliverables: [
      { id: 'del-1', title: 'Design mockup', done: false },
    ],
    change_requests: [],
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
    ...overrides,
  } as Brief;
}

function renderAt(initialPath = '/briefs/brief-1') {
  return render(
    <MemoryRouter initialEntries={[initialPath]}>
      <ToastProvider>
        <Routes>
          <Route path="/briefs/:id" element={<AnalysisResult />} />
        </Routes>
      </ToastProvider>
    </MemoryRouter>,
  );
}

describe('AnalysisResult brief updates', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('updates brief title successfully and preserves existing brief content', async () => {
    const initial = makeBrief();
    const updated = makeBrief({ title: 'Updated Brief Title' });
    vi.spyOn(api.briefs, 'get').mockResolvedValue(initial);
    const updateSpy = vi.spyOn(api.briefs, 'update').mockResolvedValue(updated);

    renderAt();

    const input = (await screen.findByDisplayValue('Original Brief Title')) as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'Updated Brief Title' } });
    fireEvent.blur(input);

    await waitFor(() => {
      expect(updateSpy).toHaveBeenCalledWith('brief-1', { title: 'Updated Brief Title' });
    });
    expect(screen.getByDisplayValue('Updated Brief Title')).toBeTruthy();
    expect(screen.getByText(/Build a landing page/)).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('rolls back title on failure, shows error, and allows retry', async () => {
    const initial = makeBrief();
    const updated = makeBrief({ title: 'Retried Title' });
    vi.spyOn(api.briefs, 'get').mockResolvedValue(initial);
    const updateSpy = vi
      .spyOn(api.briefs, 'update')
      .mockRejectedValueOnce(new Error('Server rejected update'))
      .mockResolvedValueOnce(updated);

    renderAt();

    const input = (await screen.findByDisplayValue('Original Brief Title')) as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'Retried Title' } });
    fireEvent.blur(input);

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Server rejected update');
    expect(screen.getByDisplayValue('Original Brief Title')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));

    await waitFor(() => {
      expect(screen.queryByRole('alert')).toBeNull();
    });
    expect(updateSpy).toHaveBeenCalledTimes(2);
    expect(screen.getByDisplayValue('Retried Title')).toBeTruthy();
  });

  it('prevents duplicate submissions while a save is in progress', async () => {
    let resolveUpdate!: (b: Brief) => void;
    const pendingUpdate = new Promise<Brief>((res) => {
      resolveUpdate = res;
    });

    const initial = makeBrief();
    vi.spyOn(api.briefs, 'get').mockResolvedValue(initial);
    const updateSpy = vi.spyOn(api.briefs, 'update').mockReturnValueOnce(pendingUpdate);

    renderAt();

    const input = (await screen.findByDisplayValue('Original Brief Title')) as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'First Save' } });
    fireEvent.blur(input);
    fireEvent.blur(input);

    expect(updateSpy).toHaveBeenCalledTimes(1);

    resolveUpdate(makeBrief({ title: 'First Save' }));
    await waitFor(() => {
      expect(screen.getByDisplayValue('First Save')).toBeTruthy();
    });
  });

  it('ignores stale update responses after navigating to a different brief', async () => {
    let resolveFirstUpdate!: (b: Brief) => void;
    const firstUpdate = new Promise<Brief>((res) => {
      resolveFirstUpdate = res;
    });

    const brief1 = makeBrief({ id: 'brief-1', title: 'Brief One' });
    const brief2 = makeBrief({ id: 'brief-2', title: 'Brief Two' });

    vi.spyOn(api.briefs, 'get').mockImplementation(async (id: string) => (id === 'brief-2' ? brief2 : brief1));
    vi.spyOn(api.briefs, 'update').mockReturnValueOnce(firstUpdate);

    const { unmount } = render(
      <MemoryRouter initialEntries={['/briefs/brief-1']}>
        <ToastProvider>
          <Routes>
            <Route path="/briefs/:id" element={<AnalysisResult />} />
          </Routes>
        </ToastProvider>
      </MemoryRouter>,
    );

    const input1 = (await screen.findByDisplayValue('Brief One')) as HTMLInputElement;
    fireEvent.change(input1, { target: { value: 'Stale Title' } });
    fireEvent.blur(input1);

    unmount();

    resolveFirstUpdate(makeBrief({ id: 'brief-1', title: 'Stale Title' }));
    await waitFor(() => {
      expect(screen.queryByDisplayValue('Stale Title')).toBeNull();
    });
  });
});
