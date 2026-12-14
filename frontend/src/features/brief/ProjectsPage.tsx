import { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ChevronRight, FolderOpen, Plus, Trash2 } from 'lucide-react';
import { api, errorMessage } from '../../lib/api';
import { useAsync } from '../../lib/hooks';
import { countItems } from '../../lib/analysis';
import { formatINR, formatWhen } from '../../lib/utils';
import { Button, Card, EmptyState, ErrorNotice, LoadingBlock, Pill, Segmented, StatusBadge } from '../../components/ui/primitives';
import { Modal } from '../../components/ui/overlays';
import { useToast } from '../../components/ui/Toast';
import type { Brief, Proposal, Ticket } from '../../types';
import { STATUS_PILL } from './BriefHome';

interface PendingProjectItem {
  ticket: Ticket;
  proposal: Proposal;
}

function formatRemaining(iso?: string | null): string | null {
  if (!iso) return null;
  const ms = new Date(iso).getTime() - Date.now();
  if (ms <= 0) return 'Expired';
  const hours = Math.ceil(ms / 3_600_000);
  if (hours >= 24) {
    const days = Math.floor(hours / 24);
    const rem = hours % 24;
    return rem > 0 ? `${days}d ${rem}h left` : `${days}d left`;
  }
  return `${hours}h left`;
}

async function fetchPendingProjects(): Promise<PendingProjectItem[]> {
  const tickets = await api.tickets.list({ mine: true });
  const openTickets = tickets.filter((t) => t.status === 'open');
  if (openTickets.length === 0) return [];
  const results = await Promise.all(
    openTickets.map(async (ticket) => {
      const proposals = await api.tickets.proposals(ticket.id);
      const pending = proposals.find((p) => p.status === 'accepted_pending_confirmation');
      return pending ? { ticket, proposal: pending } : null;
    }),
  );
  return results.filter((x): x is PendingProjectItem => x !== null);
}

type Filter = 'all' | 'draft' | 'published' | 'completed';

function group(b: Brief): Filter {
  if (b.status === 'completed') return 'completed';
  if (b.status === 'published') return 'published';
  return 'draft';
}

export default function ProjectsPage() {
  const navigate = useNavigate();
  const toast = useToast();
  const { data, loading, error, reload, setData } = useAsync(() => api.briefs.list(), []);
  const pending = useAsync(() => fetchPendingProjects(), []);
  const [filter, setFilter] = useState<Filter>('all');
  const [pendingDelete, setPendingDelete] = useState<Brief | null>(null);
  const [deleting, setDeleting] = useState(false);

  const rows = useMemo(() => (data ?? []).filter((b) => filter === 'all' || group(b) === filter), [data, filter]);
  const count = (f: Filter) => (data ?? []).filter((b) => f === 'all' || group(b) === f).length;

  async function handleConfirmDelete() {
    if (!pendingDelete || deleting) return;
    const target = pendingDelete;
    setDeleting(true);
    try {
      await api.briefs.delete(target.id);
      setData((prev) => (prev ?? []).filter((item) => item.id !== target.id));
      setPendingDelete(null);
      toast.success('Project deleted.');
    } catch (err) {
      toast.error(errorMessage(err, 'Could not delete project.'));
    } finally {
      setDeleting(false);
    }
  }

  return (
    <div className="mx-auto max-w-[1100px] px-5 pb-20 pt-8 sm:px-8">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-[40px] font-semibold leading-tight text-forest">My Projects</h1>
          <p className="mt-1 text-muted">Every request you have analysed, from first message to delivery.</p>
        </div>
        <Button icon={<Plus className="h-4 w-4" />} onClick={() => navigate('/', { state: { fresh: Date.now() } })}>
          New Analysis
        </Button>
      </header>

      <div className="mt-6">
        <Segmented
          value={filter}
          onChange={setFilter}
          label="Filter projects"
          options={[
            { value: 'all', label: 'All', count: count('all') },
            { value: 'draft', label: 'In progress', count: count('draft') },
            { value: 'published', label: 'Published', count: count('published') },
            { value: 'completed', label: 'Completed', count: count('completed') },
          ]}
        />
      </div>

      <div className="mt-5">
        {pending.error && <ErrorNotice message={pending.error} onRetry={pending.reload} />}
        {(pending.data ?? []).length > 0 && (
          <section className="mb-6 space-y-3" aria-label="Pending freelancer confirmation">
            <h2 className="font-sans text-sm font-bold uppercase tracking-wider text-muted">
              Awaiting Freelancer Confirmation
            </h2>
            <div className="grid gap-3 md:grid-cols-2">
              {(pending.data ?? []).map(({ ticket, proposal }) => {
                const remaining = formatRemaining(proposal.confirmation_expires_at);
                return (
                  <Card key={proposal.id} className="border-amber/40 bg-amber/5 p-5">
                    <div className="flex items-start justify-between gap-3">
                      <h3 className="font-sans text-base font-bold leading-snug">{ticket.title}</h3>
                      <Pill tone="amber">
                        Awaiting freelancer confirmation{remaining ? ` · ${remaining}` : ''}
                      </Pill>
                    </div>
                    <p className="mt-1 text-xs text-muted">
                      Freelancer: <span className="font-semibold text-ink">{proposal.freelancer_name}</span> ·{' '}
                      {formatINR(proposal.price)} · {proposal.timeline_days} days
                    </p>
                    {proposal.confirmation_expires_at && (
                      <p className="mt-1 text-[11px] text-muted-soft">
                        Confirmation deadline: {new Date(proposal.confirmation_expires_at).toLocaleString()}
                      </p>
                    )}
                    <p className="mt-2 text-xs text-muted">
                      Read-only preview: workspace activates once {proposal.freelancer_name} confirms.
                    </p>
                    <div className="mt-3 flex gap-2">
                      <Link to={`/brief/${ticket.brief_id}`}>
                        <Button size="sm" variant="secondary">View Brief</Button>
                      </Link>
                    </div>
                  </Card>
                );
              })}
            </div>
          </section>
        )}
        {error && <ErrorNotice message={error} onRetry={reload} />}
        {loading && !data ? (
          <LoadingBlock label="Loading your projects…" />
        ) : rows.length === 0 ? (
          <EmptyState
            icon={<FolderOpen className="h-5 w-5" />}
            title={filter === 'all' ? 'No projects yet' : 'Nothing here yet'}
            body="Paste a client message and BriefReady will turn it into a structured brief."
            action={<Button onClick={() => navigate('/')}>Start an analysis</Button>}
          />
        ) : (
          <div className="grid gap-3 md:grid-cols-2">
            {rows.map((b) => {
              const c = countItems(b.items);
              const pill = STATUS_PILL[b.status];
              return (
                <Link key={b.id} to={`/brief/${b.id}`} className="group block">
                  <Card className="h-full p-5 transition-colors group-hover:border-forest/40">
                    <div className="flex items-start justify-between gap-3">
                      <h2 className="font-sans text-base font-bold leading-snug">{b.title}</h2>
                      <div className="flex shrink-0 items-center gap-1.5">
                        {b.is_demo && <Pill tone="neutral">Demo data</Pill>}
                        <Pill tone={pill.tone}>{pill.label}</Pill>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            setPendingDelete(b);
                          }}
                          aria-label={`Delete ${b.title}`}
                          title="Delete project"
                          className="rounded-lg p-1 text-muted-soft transition-colors hover:bg-bad/10 hover:text-bad"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    </div>
                    <p className="mt-1 text-xs text-muted-soft">{formatWhen(b.created_at)}</p>
                    <div className="mt-4 h-1.5 overflow-hidden rounded-full bg-[#E6E3D6]">
                      <div className="h-full rounded-full bg-forest transition-all" style={{ width: `${b.readiness_score}%` }} />
                    </div>
                    <div className="mt-3 flex flex-wrap items-center gap-2">
                      <StatusBadge status="confirmed" count={c.confirmed} />
                      <StatusBadge status="unclear" count={c.unclear} />
                      <StatusBadge status="missing" count={c.missing} />
                      <span className="ml-auto inline-flex items-center gap-1 text-xs font-semibold text-muted">
                        {b.readiness_score}% ready <ChevronRight className="h-3.5 w-3.5 transition-transform group-hover:translate-x-0.5" />
                      </span>
                    </div>
                  </Card>
                </Link>
              );
            })}
          </div>
        )}
      </div>

      <Modal
        open={Boolean(pendingDelete)}
        onClose={() => {
          if (!deleting) setPendingDelete(null);
        }}
        title="Delete project?"
        size="sm"
        footer={
          <>
            <Button variant="secondary" disabled={deleting} onClick={() => setPendingDelete(null)}>
              Cancel
            </Button>
            <Button variant="danger" loading={deleting} onClick={handleConfirmDelete}>
              Delete
            </Button>
          </>
        }
      >
        <p className="text-sm text-muted">
          Are you sure you want to permanently delete <span className="font-semibold text-ink">{pendingDelete?.title}</span>? This action cannot be undone.
        </p>
      </Modal>
    </div>
  );
}
