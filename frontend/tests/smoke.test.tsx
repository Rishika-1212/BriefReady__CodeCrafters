import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import App from '../src/App';
import { AuthProvider } from '../src/context/AuthContext';
import { ToastProvider } from '../src/components/ui/Toast';
import { resetMockData } from '../src/lib/mockFallback';
import { api } from '../src/lib/api';
import { EXAMPLE_REQUEST } from '../src/features/brief/examples';

const errors: string[] = [];
beforeEach(() => {
  errors.length = 0;
  localStorage.clear();
  sessionStorage.clear();
  localStorage.setItem('briefready.demoData', 'on'); // most tests use the sample data
  resetMockData();
  vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => { errors.push(a.map(String).join(' ').slice(0, 300)); });
});

let current: { unmount: () => void } | null = null;
function mount(path = '/', view?: 'client' | 'freelancer') {
  current?.unmount(); // one app at a time, so role/name queries are unambiguous
  if (view) localStorage.setItem('briefready.viewRole', view);
  current = render(
    <MemoryRouter initialEntries={[path]}>
      <ToastProvider><AuthProvider><App /></AuthProvider></ToastProvider>
    </MemoryRouter>,
  );
  return current;
}
const T = { timeout: 8000 };

async function guestIn(role: 'client' | 'freelancer' = 'client') {
  if (role === 'freelancer') fireEvent.click(screen.getByRole('button', { name: /Freelancer/ }));
  fireEvent.click(await screen.findByRole('button', { name: /Continue as Guest/ }));
  if (role === 'freelancer') await screen.findByText('Inspect before you commit.', undefined, T);
  else await screen.findByText('Clarity before commitment.', undefined, T);
}

describe('BriefReady smoke', () => {
  it('auth -> analyse -> receipt -> reply -> publish -> proposals -> server -> milestones -> scope guard', async () => {
    mount('/login');
    await guestIn('client');

    // home
    expect(screen.getByText(/0 \/ 10,000 characters/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Try Example/ }));
    expect((screen.getByLabelText('Project brief') as HTMLTextAreaElement).value).toMatch(/StrideCo/);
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
    const mine = (await api.tickets.list({ mine: true }))[0];
    await api.tickets.submitProposal(mine.id, { price: 70000, timeline_days: 30, note: 'I can build this with weekly demos and clear milestones.' });
    fireEvent.click(await screen.findByRole('button', { name: /Your tickets|Back/ }).catch(() => document.body));
    mount('/tickets', 'client');
    const reviewBtn = (await screen.findAllByRole('button', { name: /Review Proposals \(1\)/ }, T))[0];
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

  it('freelancer is locked to their role and demo data fills Find Work, Applied and Accepted', async () => {
    mount('/login');
    await guestIn('freelancer');
    expect(screen.queryByRole('tablist', { name: /Switch view|Demo Role Switcher/ })).toBeNull();
    expect(screen.getAllByText('Find Work').length).toBe(1); // sidebar link only, no duplicate button
    expect(screen.getByRole('switch', { name: 'Demo data' }).getAttribute('aria-checked')).toBe('true');
    mount('/find-work');
    await screen.findByText('Landing page for our fintech startup called Finwise', { exact: false }, T).catch(() => screen.findAllByText(/Finwise/, undefined, T));
    expect(screen.getByRole('tab', { name: /Applied 1/ })).toBeTruthy();
    expect(screen.getByRole('tab', { name: /Accepted 1/ })).toBeTruthy();
  });

  it('freelancer: no predefined jobs; apply -> applied -> accepted -> plan -> client accepts -> build kit', async () => {
    localStorage.setItem('briefready.demoData', 'off');
    mount('/login');
    await guestIn('freelancer');

    // Nothing is pre-filled: with no client tickets the board is empty.
    mount('/find-work', 'freelancer');
    await screen.findByRole('heading', { name: 'Find Work' }, T);
    await screen.findByText('No open projects right now', undefined, T);
    expect(screen.queryByText(/Finwise|SmileCare|PawPals/)).toBeNull();

    // A client publishes a ticket (same browser user plays both sides in demo mode).
    const brief = await api.briefs.analyze(EXAMPLE_REQUEST);
    await api.tickets.create({ brief_id: brief.id, skills: ['React'], budget_min: 50000, budget_max: 90000, deadline: null, publish: true });
    mount('/find-work', 'freelancer');
    fireEvent.click((await screen.findAllByText(/0 freelancers applied|Be the first to apply/, undefined, T))[0]);
    await screen.findByText('Submit a proposal', undefined, T);
    fireEvent.change(screen.getByLabelText(/Note to the client/), { target: { value: 'I would build this in React with weekly demos and clear milestones.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Submit proposal' }));
    await screen.findByText('Your proposal', undefined, T);

    // Applied filter shows it, with the applicant count.
    mount('/find-work', 'freelancer');
    fireEvent.click(await screen.findByRole('tab', { name: /Applied/ }));
    await screen.findByText('Awaiting client', undefined, T);
    expect(screen.getAllByText(/No other freelancers have applied/).length).toBeGreaterThan(0);

    // Client accepts -> Accepted filter + private server with general / progress / deliverables.
    const job = (await api.freelancer.jobs())[0];
    const server = await api.tickets.acceptProposal(job.proposal.id);
    expect(server.channels.map((c) => c.kind)).toEqual(expect.arrayContaining(['general', 'progress', 'deliverables']));
    mount('/find-work', 'freelancer');
    fireEvent.click(await screen.findByRole('tab', { name: /Accepted/ }));
    await screen.findByRole('button', { name: /Open private server/ }, T);

    // Workspace: generate summary + plan.
    mount('/workspace', 'freelancer');
    fireEvent.click(await screen.findByRole('button', { name: /Generate summary and plan/ }, T));
    await screen.findByText('Delivery plan', undefined, T);
    for (const label of ['Confirmed', 'Unclear', 'Missing', 'Deliverables']) {
      expect(screen.getAllByText(new RegExp(`^${label}$`)).length).toBeGreaterThan(0);
    }
    expect(screen.queryByText('Why did you change the plan?')).toBeNull();

    // Changing the plan re-estimates cost and demands an explanation.
    const hours = screen.getAllByLabelText('Hours')[0] as HTMLInputElement;
    fireEvent.change(hours, { target: { value: String(Number(hours.value) + 20) } });
    await screen.findByText('Why did you change the plan?', undefined, T);
    fireEvent.click(screen.getByRole('button', { name: /Send plan and price to client/ }));
    await screen.findByText(/explain your approach/i, undefined, T);
    fireEvent.change(screen.getByPlaceholderText(/Explain your approach/), { target: { value: 'I added extra hours for the checkout flow because it is the riskiest part.' } });
    // Changing the price needs its own explanation.
    const price = screen.getByLabelText('Your price (₹)') as HTMLInputElement;
    fireEvent.change(price, { target: { value: String(Number(price.value) + 1000) } });
    await screen.findByText('Why is your price different from the estimate?', undefined, T);
    fireEvent.click(screen.getByRole('button', { name: /Send plan and price to client/ }));
    await screen.findByText(/explain why/i, undefined, T);
    fireEvent.change(screen.getByPlaceholderText(/Explain the pricing/), { target: { value: 'Rounded up to cover the third-party payment sandbox setup.' } });
    fireEvent.click(screen.getByRole('button', { name: /Send plan and price to client/ }));
    await screen.findByText(/Sent to the client/, undefined, T);

    // Client accepts -> build kit unlocks, prompt gets improved.
    await api.plans.respond(server.id, 'accept', '');
    mount('/workspace', 'freelancer');
    fireEvent.click(await screen.findByRole('button', { name: /Generate diagrams and prompt/ }, T));
    await screen.findByText('System architecture', undefined, T);
    fireEvent.change(screen.getByLabelText('Build prompt'), { target: { value: 'make a dashbord with ligin' } });
    fireEvent.click(screen.getByRole('button', { name: /Save and improve/ }));
    await waitFor(() => expect((screen.getByLabelText('Build prompt') as HTMLTextAreaElement).value).toMatch(/dashboard with login/i), T);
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
    expect(links.length).toBeGreaterThanOrEqual(3); // home + Acme + Spice Route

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

  it('freelancer server has general, progress and deliverables channels; plan shows in #progress', async () => {
    mount('/login');
    await guestIn('freelancer');
    const brief = await api.briefs.analyze(EXAMPLE_REQUEST);
    const ticket = await api.tickets.create({ brief_id: brief.id, skills: ['React'], budget_min: 50000, budget_max: 90000, deadline: null, publish: true });
    const proposal = await api.tickets.submitProposal(ticket.id, { price: 70000, timeline_days: 60, note: 'I can build this with weekly demos and clear milestones.' });
    const server = await api.tickets.acceptProposal(proposal.id);
    await api.plans.generate(server.id);
    mount(`/servers/${server.id}`, 'freelancer');
    const side = await screen.findByRole('complementary', undefined, T).catch(() => document.body);
    void side;
    await screen.findAllByText('progress', undefined, T);
    expect(screen.getAllByText('general').length).toBeGreaterThan(0);
    expect(screen.getAllByText('deliverables').length).toBeGreaterThan(0);
    expect(errors, errors.join('\n')).toEqual([]);
  });
});
