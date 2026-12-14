
import { describe, it, expect, vi, beforeEach } from 'vitest';

// Hermetic env: the smoke suite exercises the demo/mock backend, so a developer's local frontend/.env (live Supabase + API
// URLs) must never leak in. Runs before the module imports below.
vi.hoisted(() => {
  const env = import.meta.env as Record<string, unknown>;
  for (const k of ['VITE_API_BASE_URL', 'VITE_API_URL', 'VITE_SUPABASE_URL', 'VITE_SUPABASE_PUBLISHABLE_KEY', 'VITE_SUPABASE_ANON_KEY']) env[k] = '';
});
import { cleanup, render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import App from '../src/App';
import { AuthProvider } from '../src/context/AuthContext';
import { ToastProvider } from '../src/components/ui/Toast';
import { resetMockData } from '../src/lib/mockFallback';
import { api } from '../src/lib/api';
import { EXAMPLE_REQUEST } from '../src/features/brief/examples';

const errors: string[] = [];

let current: { unmount: () => void } | null = null;

const T = { timeout: 8000 };

beforeEach(() => {
  current?.unmount();
  current = null;
  cleanup();

  vi.restoreAllMocks();

  errors.length = 0;

  localStorage.clear();
  sessionStorage.clear();

  localStorage.setItem('briefready.demoData', 'on');

  resetMockData();

  vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => {
    errors.push(a.map(String).join(' ').slice(0, 300));
  });
});

function mount(path = '/', view?: 'client' | 'freelancer') {
  current?.unmount();

  if (view) {
    localStorage.setItem('briefready.viewRole', view);
  }

  current = render(
    <MemoryRouter initialEntries={[path]}>
      <ToastProvider>
        <AuthProvider>
          <App />
        </AuthProvider>
      </ToastProvider>
    </MemoryRouter>,
  );

  return current;
}

async function guestIn(role: 'client' | 'freelancer' = 'client') {
  if (role === 'freelancer') {
    fireEvent.click(
      screen.getByRole('button', { name: /Freelancer/ }),
    );
  }

  fireEvent.click(
    await screen.findByRole('button', { name: /Continue as Guest/ }),
  );

  if (role === 'freelancer') {
    await screen.findByText('Inspect before you commit.', undefined, T);
  } else {
    await screen.findByText('Clarity before commitment.', undefined, T);
  }
}

describe('BriefReady smoke tests', () => {

  // 1. Client: analyse brief, update requirements, publish,
  // accept proposal and test scope-change protection.
  it('client: analyse -> reply -> publish -> proposal -> server -> scope guard', async () => {
    mount('/login');
    await guestIn('client');

    // Home page
    expect(screen.getByText(/0 \/ 10,000 characters/)).toBeTruthy();

    fireEvent.click(
      screen.getByRole('button', { name: /Try Example/ }),
    );

    expect(
      (screen.getByLabelText('Client message') as HTMLTextAreaElement).value,
    ).toMatch(/StrideCo/);

    fireEvent.click(
      screen.getByRole('button', { name: /Analyse Request/ }),
    );

    // Analysis result
    await screen.findByText('Clarification Readiness Score', undefined, T);

    expect(screen.getByText('Original client message')).toBeTruthy();

    expect(
      screen.getAllByText(/Locked · verbatim/).length,
    ).toBeGreaterThan(0);

    const itemBtn = (
      await screen.findAllByRole('button', { pressed: false })
    ).find((b) => /Online storefront/.test(b.textContent ?? ''))!;

    fireEvent.click(itemBtn);

    await waitFor(() => {
      expect(
        document.querySelector('[data-active="true"]'),
      ).toBeTruthy();
    });

    // What-if analysis
    const before = screen.getByRole('meter').getAttribute('aria-valuenow');

    fireEvent.click(
      screen.getByRole('switch', { name: /Include Analytics/ }),
    );

    await waitFor(() => {
      expect(
        screen.getByRole('meter').getAttribute('aria-valuenow'),
      ).not.toBe(before);
    });

    // Client reply
    fireEvent.click(
      screen.getAllByRole('button', { name: /Paste Client Reply/ })[0],
    );

    const ta = await screen.findByLabelText('Client’s reply');

    fireEvent.change(ta, {
      target: {
        value: 'Budget is ₹80,000. We need it live by 20 Oct. Payments via UPI and cards. We will provide logo and product photos.',
      },
    });

    fireEvent.click(
      screen.getByRole('button', { name: /Update TBC items/ }),
    );

    await screen.findByText(/open items? confirmed/, undefined, T);

    // Publish ticket
    fireEvent.click(
      screen.getByRole('button', { name: /Publish as Verified Ticket/ }),
    );

    fireEvent.click(
      await screen.findByRole('button', { name: 'Publish ticket' }),
    );

    await screen.findByText('Your tickets', undefined, T);

    // Create a proposal for the published ticket
    const mine = (await api.tickets.list({ mine: true }))[0];

    expect(mine).toBeTruthy();

    await api.tickets.submitProposal(mine.id, {
      price: 70000,
      timeline_days: 30,
      note: 'I can build this with weekly demos and clear milestones.',
    });

    // Open proposal review
    mount('/tickets', 'client');

    const reviewBtn = (
      await screen.findAllByRole('button', {
        name: /Review Proposals \(1\)/,
      }, T)
    )[0];

    fireEvent.click(reviewBtn);

    fireEvent.click(
      (await screen.findAllByRole('button', {
        name: 'Accept Proposal',
      }, T))[0],
    );

    // Acceptance is mutual: the client's accept leaves the proposal awaiting the freelancer's confirmation,
    // and only the freelancer's confirmation creates the project server.
    await screen.findByText(/Waiting for freelancer confirmation/, undefined, T);
    const pendingProposal = (await api.tickets.proposals(mine.id)).find((p) => p.status === 'accepted_pending_confirmation')!;
    expect(pendingProposal).toBeTruthy();
    const projectServer = await api.tickets.confirmProposal(pendingProposal.id);
    mount(`/servers/${projectServer.id}`, 'client');

    // Server
    await screen.findAllByText('Deliverable progress', undefined, T);

    expect(
      screen.getAllByText('requirements').length,
    ).toBeGreaterThan(0);

    // Scope guard: detect an out-of-scope request
    const box = screen.getByLabelText('Message #general');

    fireEvent.change(box, {
      target: {
        value: 'Can you also add table reservations? Customers keep asking.',
      },
    });

    fireEvent.click(
      screen.getByRole('button', { name: 'Send message' }),
    );

    await screen.findByText(
      /Possible scope change detected/,
      undefined,
      T,
    );

    fireEvent.click(
      screen.getByRole('button', {
        name: /Propose as Change Request/,
      }),
    );

    await screen.findByText(
      /Waiting for dual approval/,
      undefined,
      T,
    );

    expect(
      screen.getAllByText(/Client accepted/).length,
    ).toBeGreaterThan(0);

    expect(errors, errors.join('\n')).toEqual([]);
  });


  // 2. Client: Aastha's demo proposal workflow.
  // Tests the three sample proposals and mutual acceptance.
  it('client: review demo proposals and wait for freelancer confirmation', async () => {
    mount('/login');
    await guestIn('client');

    // Home page
    expect(screen.getByText(/0 \/ 10,000 characters/)).toBeTruthy();

    fireEvent.click(
      screen.getByRole('button', { name: /Try Example/ }),
    );

    expect(
      (screen.getByLabelText('Client message') as HTMLTextAreaElement).value,
    ).toMatch(/StrideCo/);

    fireEvent.click(
      screen.getByRole('button', { name: /Analyse Request/ }),
    );

    // Analysis result
    await screen.findByText('Clarification Readiness Score', undefined, T);

    expect(screen.getByText('Original client message')).toBeTruthy();

    expect(
      screen.getAllByText(/Locked · verbatim/).length,
    ).toBeGreaterThan(0);

    const itemBtn = (
      await screen.findAllByRole('button', { pressed: false })
    ).find((b) => /Online storefront/.test(b.textContent ?? ''))!;

    fireEvent.click(itemBtn);

    await waitFor(() => {
      expect(
        document.querySelector('[data-active="true"]'),
      ).toBeTruthy();
    });

    // What-if
    const before = screen.getByRole('meter').getAttribute('aria-valuenow');

    fireEvent.click(
      screen.getByRole('switch', { name: /Include Analytics/ }),
    );

    await waitFor(() => {
      expect(
        screen.getByRole('meter').getAttribute('aria-valuenow'),
      ).not.toBe(before);
    });

    // Reply
    fireEvent.click(
      screen.getAllByRole('button', { name: /Paste Client Reply/ })[0],
    );

    const ta = await screen.findByLabelText('Client’s reply');

    fireEvent.change(ta, {
      target: {
        value: 'Budget is ₹80,000. We need it live by 20 Oct. Payments via UPI and cards. We will provide logo and product photos.',
      },
    });

    fireEvent.click(
      screen.getByRole('button', { name: /Update TBC items/ }),
    );

    await screen.findByText(/open items? confirmed/, undefined, T);

    // Publish
    fireEvent.click(
      screen.getByRole('button', { name: /Publish as Verified Ticket/ }),
    );

    fireEvent.click(
      await screen.findByRole('button', { name: 'Publish ticket' }),
    );

    await screen.findByText('Your tickets', undefined, T);

    // Review the three demo proposals
    const reviewBtn = (
      await screen.findAllByRole('button', {
        name: /Review Proposals \(3\)/,
      }, T)
    )[0];

    fireEvent.click(reviewBtn);

    const accept = (
      await screen.findAllByRole('button', {
        name: 'Accept Proposal',
      }, T)
    )[0];

    fireEvent.click(accept);

    // Client waits for freelancer's confirmation
    await screen.findByText(
      /Waiting for freelancer confirmation/,
      undefined,
      T,
    );

    expect(errors, errors.join('\n')).toEqual([]);
  });


  // 3. Freelancer: role restriction and demo data.
  it('freelancer: demo data fills Find Work, Applied and Accepted', async () => {
    mount('/login');
    await guestIn('freelancer');

    expect(
      screen.getAllByText('Find Work').length,
    ).toBe(1);

    expect(
      screen.getByRole('switch', { name: 'Demo data' }).getAttribute('aria-checked'),
    ).toBe('true');

    mount('/find-work', 'freelancer');

    await screen.findByText(
      'Landing page for our fintech startup called Finwise',
      { exact: false },
      T,
    ).catch(() => screen.findAllByText(/Finwise/, undefined, T));

    expect(
      screen.getByRole('tab', { name: /Applied 1/ }),
    ).toBeTruthy();

    expect(
      screen.getByRole('tab', { name: /Accepted 1/ }),
    ).toBeTruthy();

    expect(errors, errors.join('\n')).toEqual([]);
  });


  // 4. Freelancer: apply, plan, pricing and build kit.
  it('freelancer: apply -> accepted -> workspace plan -> build kit', async () => {
    localStorage.setItem('briefready.demoData', 'off');

    mount('/login');
    await guestIn('freelancer');

    // Empty board when demo data is disabled
    mount('/find-work', 'freelancer');

    await screen.findByRole('heading', {
      name: 'Find Work',
    }, T);

    await screen.findByText(
      'No open projects right now',
      undefined,
      T,
    );

    expect(
      screen.queryByText(/Finwise|SmileCare|PawPals/),
    ).toBeNull();

    // Client creates a ticket
    const brief = await api.briefs.analyze(EXAMPLE_REQUEST);

    const ticket = await api.tickets.create({
      brief_id: brief.id,
      skills: ['React'],
      budget_min: 50000,
      budget_max: 90000,
      deadline: null,
      publish: true,
    });

    // Freelancer applies
    mount('/find-work', 'freelancer');

    fireEvent.click(
      (await screen.findAllByText(
        /0 freelancers applied|Be the first to apply/,
        undefined,
        T,
      ))[0],
    );

    await screen.findByText('Submit a proposal', undefined, T);

    fireEvent.change(
      screen.getByLabelText(/Note to the client/),
      {
        target: {
          value: 'I would build this in React with weekly demos and clear milestones.',
        },
      },
    );

    fireEvent.click(
      screen.getByRole('button', { name: 'Submit proposal' }),
    );

    await screen.findByText('Your proposal', undefined, T);

    // Applied filter
    mount('/find-work', 'freelancer');

    fireEvent.click(
      await screen.findByRole('tab', { name: /Applied/ }),
    );

    await screen.findByText('Awaiting client', undefined, T);

    expect(
      screen.getAllByText(/No other freelancers have applied/).length,
    ).toBeGreaterThan(0);

    // Client accepts proposal
    const job = (await api.freelancer.jobs())[0];

    // Acceptance is mutual now: the client accepts, then the freelancer confirms and the server is created.
    await api.tickets.acceptProposal(job.proposal.id);
    const server = await api.tickets.confirmProposal(job.proposal.id);

    expect(
      server.channels.map((c) => c.kind),
    ).toEqual(
      expect.arrayContaining(['general', 'progress', 'deliverables']),
    );

    // Accepted filter
    mount('/find-work', 'freelancer');

    fireEvent.click(
      await screen.findByRole('tab', { name: /Accepted/ }),
    );

    await screen.findByRole(
      'button',
      { name: /Open private server/ },
      T,
    );

    // Workspace: generate summary and plan
    mount('/workspace', 'freelancer');

    fireEvent.click(
      await screen.findByRole(
        'button',
        { name: /Generate summary and plan/ },
        T,
      ),
    );

    await screen.findByText('Delivery plan', undefined, T);

    for (const label of [
      'Confirmed',
      'Unclear',
      'Missing',
      'Deliverables',
    ]) {
      expect(
        screen.getAllByText(new RegExp(`^${label}$`)).length,
      ).toBeGreaterThan(0);
    }

    expect(
      screen.queryByText('Why did you change the plan?'),
    ).toBeNull();

    // Change estimated hours
    const hours = screen.getAllByLabelText('Hours')[0] as HTMLInputElement;

    fireEvent.change(hours, {
      target: {
        value: String(Number(hours.value) + 20),
      },
    });

    await screen.findByText('Why did you change the plan?', undefined, T);

    fireEvent.click(
      screen.getByRole('button', {
        name: /Send plan and price to client/,
      }),
    );

    await screen.findByText(/explain your approach/i, undefined, T);

    fireEvent.change(
      screen.getByPlaceholderText(/Explain your approach/),
      {
        target: {
          value: 'I added extra hours for the checkout flow because it is the riskiest part.',
        },
      },
    );

    // Change price
    const price = screen.getByLabelText('Your price (₹)') as HTMLInputElement;

    fireEvent.change(price, {
      target: {
        value: String(Number(price.value) + 1000),
      },
    });

    await screen.findByText(
      'Why is your price different from the estimate?',
      undefined,
      T,
    );

    fireEvent.click(
      screen.getByRole('button', {
        name: /Send plan and price to client/,
      }),
    );

    await screen.findByText(/explain why/i, undefined, T);

    fireEvent.change(
      screen.getByPlaceholderText(/Explain the pricing/),
      {
        target: {
          value: 'Rounded up to cover the third-party payment sandbox setup.',
        },
      },
    );

    fireEvent.click(
      screen.getByRole('button', {
        name: /Send plan and price to client/,
      }),
    );

    await screen.findByText(/Sent to the client/, undefined, T);

    // Client accepts plan
    await api.plans.respond(server.id, 'accept', '');

    // Build kit
    mount('/workspace', 'freelancer');

    fireEvent.click(
      await screen.findByRole(
        'button',
        { name: /Generate diagrams and prompt/ },
        T,
      ),
    );

    await screen.findByText('System architecture', undefined, T);

    fireEvent.change(
      screen.getByLabelText('Build prompt'),
      {
        target: {
          value: 'make a dashbord with ligin',
        },
      },
    );

    fireEvent.click(
      screen.getByRole('button', { name: /Save and improve/ }),
    );

    await waitFor(() => {
      expect(
        (screen.getByLabelText('Build prompt') as HTMLTextAreaElement).value,
      ).toMatch(/dashboard with login/i);
    }, T);

    expect(errors, errors.join('\n')).toEqual([]);
  });


  // 5. Client: search page matching and new-talent badge.
  it('search page shows explainable breakdown and new-talent badge', async () => {
    mount('/login');
    await guestIn('client');

    mount('/search');

    await screen.findAllByText(/Match score/, undefined, T);

    expect(
      screen.getAllByText(/project floor/).length,
    ).toBeGreaterThan(3);

    expect(
      screen.getAllByText(/New talent/i).length,
    ).toBeGreaterThan(0);

    expect(errors, errors.join('\n')).toEqual([]);
  });


  // 6. Client: review completed project and accept milestone.
  it('client: reviews unlock on completed server and accepts submitted milestone', async () => {
    mount('/login');
    await guestIn('client');

    mount('/servers');

    await screen.findAllByText('Deliverable progress', undefined, T);

    const rail = screen.getByRole('navigation', {
      name: 'Project servers',
    });

    const links = within(rail).getAllByRole('link');

    expect(links.length).toBeGreaterThanOrEqual(3);

    // Completed Acme project
    fireEvent.click(
      within(rail).getByTitle(/Acme/),
    );

    const reviewBtn = await screen.findByRole(
      'button',
      { name: /Leave a review/ },
      T,
    );

    fireEvent.click(reviewBtn);

    fireEvent.click(
      await screen.findByRole('radio', { name: '5 stars' }),
    );

    fireEvent.click(
      screen.getByRole('button', { name: 'Submit review' }),
    );

    await screen.findAllByText(/Review posted/, undefined, T);

    expect(
      screen.getAllByText(/Aarav Mehta/).length,
    ).toBeGreaterThan(0);

    // Active project: reviews remain locked
    fireEvent.click(
      within(rail).getByTitle(/Spice Route/),
    );

    await screen.findAllByText(
      /Reviews unlock once every deliverable milestone is accepted/,
      undefined,
      T,
    );

    // Client accepts submitted milestone
    fireEvent.click(
      (await screen.findAllByRole(
        'button',
        { name: /Accept Deliverable/ },
      ))[0],
    );

    fireEvent.click(
      await screen.findByRole(
        'button',
        { name: /Confirm Acceptance/ },
      ),
    );

    await waitFor(() => {
      expect(
        screen.getAllByText(/Accepted/).length,
      ).toBeGreaterThan(2);
    }, T);

    expect(errors, errors.join('\n')).toEqual([]);
  });


  // 7. Freelancer: server channels and progress plan.
  it('freelancer: server has general, progress and deliverables channels', async () => {
    mount('/login');
    await guestIn('freelancer');

    const brief = await api.briefs.analyze(EXAMPLE_REQUEST);

    const ticket = await api.tickets.create({
      brief_id: brief.id,
      skills: ['React'],
      budget_min: 50000,
      budget_max: 90000,
      deadline: null,
      publish: true,
    });

    const proposal = await api.tickets.submitProposal(ticket.id, {
      price: 70000,
      timeline_days: 60,
      note: 'I can build this with weekly demos and clear milestones.',
    });

    await api.tickets.acceptProposal(proposal.id);
    const server = await api.tickets.confirmProposal(proposal.id);

    await api.plans.generate(server.id);

    mount(`/servers/${server.id}`, 'freelancer');

    await screen.findAllByText('progress', undefined, T);

    expect(
      screen.getAllByText('general').length,
    ).toBeGreaterThan(0);

    expect(
      screen.getAllByText('deliverables').length,
    ).toBeGreaterThan(0);

    expect(errors, errors.join('\n')).toEqual([]);
  });


  // 8. Freelancer: submit deliverable for client review.
  it('freelancer: can submit a deliverable for client review', async () => {
    mount('/login');
    await guestIn('freelancer');

    mount('/servers', 'freelancer');

    await screen.findAllByText('Milestones', undefined, T);

    fireEvent.click(
      (await screen.findAllByRole(
        'button',
        { name: /Submit Deliverable/ },
      ))[0],
    );

    fireEvent.change(
      await screen.findByLabelText('What did you deliver?'),
      {
        target: {
          value: 'Member login is done and ready to check.',
        },
      },
    );

    fireEvent.click(
      screen.getByRole('button', { name: 'Submit for review' }),
    );

    await screen.findAllByText(
      /Submitted\. Waiting for/,
      undefined,
      T,
    );

    expect(errors, errors.join('\n')).toEqual([]);
  });

});
