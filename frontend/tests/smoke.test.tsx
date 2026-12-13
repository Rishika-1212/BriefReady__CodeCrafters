import { describe, it, expect, vi, beforeEach } from 'vitest';
import { cleanup, render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import App from '../src/App';
import { AuthProvider } from '../src/context/AuthContext';
import { ToastProvider } from '../src/components/ui/Toast';
import { resetMockData } from '../src/lib/mockFallback';

const errors: string[] = [];
beforeEach(() => {
  errors.length = 0;
  resetMockData();
  vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => { errors.push(a.map(String).join(' ').slice(0, 300)); });
});

function mount(path = '/', view?: 'client' | 'freelancer') {
  if (view) localStorage.setItem('briefready.viewRole', view);
  return render(
    <MemoryRouter initialEntries={[path]}>
      <ToastProvider><AuthProvider><App /></AuthProvider></ToastProvider>
    </MemoryRouter>,
  );
}
const T = { timeout: 8000 };

async function guestIn(role: 'client' | 'freelancer' = 'client') {
  if (role === 'freelancer') fireEvent.click(screen.getByRole('button', { name: /Freelancer/ }));
  fireEvent.click(await screen.findByRole('button', { name: /Continue as Guest/ }));
  if (role === 'freelancer') {
    await screen.findAllByRole('button', { name: /Browse Open Briefs/ }, T);
  } else {
    await screen.findByText('Clarity before commitment.', undefined, T);
  }
}

describe('BriefReady smoke', () => {
  it('auth -> analyse -> receipt -> reply -> publish -> proposals -> server -> milestones -> scope guard', async () => {
    mount('/login');
    await guestIn('client');

    // home
    expect(screen.getByText(/0 \/ 10,000 characters/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Try Example/ }));
    expect((screen.getByLabelText('Client message') as HTMLTextAreaElement).value).toMatch(/StrideCo/);
    fireEvent.click(screen.getByRole('button', { name: /Analyse Request/ }));

    // result
    await screen.findByText('Clarification Readiness Score', undefined, T);
    expect(screen.getByText('Original client message')).toBeTruthy();
    expect(screen.getAllByText(/Locked · verbatim/).length).toBeGreaterThan(0);
    const itemBtn = (await screen.findAllByRole('button', { pressed: false })).find((b) => /Online storefront/.test(b.textContent ?? ''))!;
    fireEvent.click(itemBtn);
    await waitFor(() => expect(document.querySelector('[data-active="true"]')).toBeTruthy());

    // what-if
    const before = screen.getByRole('meter').getAttribute('aria-valuenow');
    fireEvent.click(screen.getByRole('switch', { name: /Include Analytics/ }));
    await waitFor(() => expect(screen.getByRole('meter').getAttribute('aria-valuenow')).not.toBe(before));

    // reply
    fireEvent.click(screen.getAllByRole('button', { name: /Paste Client Reply/ })[0]);
    const ta = await screen.findByLabelText('Client’s reply');
    fireEvent.change(ta, { target: { value: 'Budget is ₹80,000. We need it live by 20 Oct. Payments via UPI and cards. We will provide logo and product photos.' } });
    fireEvent.click(screen.getByRole('button', { name: /Update TBC items/ }));
    await screen.findByText(/open items? confirmed/, undefined, T);

    // publish
    fireEvent.click(screen.getByRole('button', { name: /Publish as Verified Ticket/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Publish ticket' }));
    await screen.findByText('Your tickets', undefined, T);
    const reviewBtn = (await screen.findAllByRole('button', { name: /Review Proposals \(3\)/ }, T))[0];
    fireEvent.click(reviewBtn);
    const accept = (await screen.findAllByRole('button', { name: 'Accept Proposal' }, T))[0];
    fireEvent.click(accept);

    // server
    await screen.findAllByText('Deliverable progress', undefined, T);
    expect(screen.getAllByText('requirements').length).toBeGreaterThan(0);

    // scope guard (dual-approval workflow)
    const box = screen.getByLabelText('Message #general');
    fireEvent.change(box, { target: { value: 'Can you also add table reservations? Customers keep asking.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    await screen.findByText(/Possible scope change detected/, undefined, T);
    fireEvent.click(screen.getByRole('button', { name: /Propose as Change Request/ }));
    await screen.findByText(/Waiting for dual approval/, undefined, T);
    expect(screen.getAllByText(/Client accepted/).length).toBeGreaterThan(0);

    expect(errors, errors.join('\n')).toEqual([]);
  });

  it('freelancer: board -> proposal; servers -> submit deliverable; search breakdown', async () => {
    mount('/login');
    await guestIn('freelancer');
    window.history.pushState({}, '', '/');
    cleanup();
    mount('/tickets', 'freelancer');
    await screen.findByRole('heading', { name: 'Open Briefs & Jobs' }, T);
    const cards = await screen.findAllByRole('button', { name: /Readiness|ready/ }).catch(() => []);
    void cards;
    fireEvent.click((await screen.findAllByText(/Landing Page for Finwise|Finwise/))[0]);
    await screen.findByText('Submit a proposal', undefined, T);
    fireEvent.click(screen.getByRole('button', { name: /Draft with AI Copilot/ }));
    await screen.findByText(/AI Copilot Analysis/, undefined, T);
    fireEvent.change(screen.getByLabelText(/Note to the client/), { target: { value: 'I would build this in Webflow with a clean CMS and weekly demos.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Submit proposal' }));
    await screen.findByText('Your proposal', undefined, T);
    expect(errors, errors.join('\n')).toEqual([]);
  });

  it('search page shows explainable breakdown and new-talent badge', async () => {
    mount('/login');
    await guestIn('client');
    mount('/search');
    await screen.findAllByText(/Match score/, undefined, T);
    expect(screen.getAllByText(/project floor/).length).toBeGreaterThan(3);
    expect(screen.getAllByText(/New talent/i).length).toBeGreaterThan(0);
    expect(errors, errors.join('\n')).toEqual([]);
  });

  it('reviews unlock on the completed server; client can accept a submitted milestone', async () => {
    mount('/login');
    await guestIn('client');
    mount('/servers');
    await screen.findAllByText('Deliverable progress', undefined, T);
    const rail = screen.getByRole('navigation', { name: 'Project servers' });
    const links = within(rail).getAllByRole('link');
    expect(links.length).toBeGreaterThanOrEqual(4);

    // completed Acme project
    fireEvent.click(within(rail).getByTitle(/Acme/));
    const reviewBtn = await screen.findByRole('button', { name: /Leave a review/ }, T);
    fireEvent.click(reviewBtn);
    fireEvent.click(await screen.findByRole('radio', { name: '5 stars' }));
    fireEvent.click(screen.getByRole('button', { name: 'Submit review' }));
    await screen.findAllByText(/Review posted/, undefined, T);
    expect(screen.getAllByText(/Aarav Mehta/).length).toBeGreaterThan(0);

    // active project: reviews locked
    fireEvent.click(within(rail).getByTitle(/Spice Route/));
    await screen.findAllByText(/Reviews unlock once every deliverable milestone is accepted/, undefined, T);
    // client can accept the submitted milestone
    fireEvent.click((await screen.findAllByRole('button', { name: /Accept Deliverable/ }))[0]);
    fireEvent.click(await screen.findByRole('button', { name: /Confirm Acceptance/ }));
    await waitFor(() => expect(screen.getAllByText(/Accepted/).length).toBeGreaterThan(2), T);
    expect(errors, errors.join('\n')).toEqual([]);
  });

  it('freelancer view of a server submits a deliverable', async () => {
    mount('/login');
    await guestIn('freelancer');
    mount('/servers', 'freelancer');
    await screen.findAllByText('Milestones', undefined, T);
    fireEvent.click((await screen.findAllByRole('button', { name: /Submit Deliverable/ }))[0]);
    fireEvent.change(await screen.findByLabelText('What did you deliver?'), { target: { value: 'Member login is done and ready to check.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Submit for review' }));
    await screen.findAllByText(/Submitted\. Waiting for/, undefined, T);
    expect(errors, errors.join('\n')).toEqual([]);
  });
});
