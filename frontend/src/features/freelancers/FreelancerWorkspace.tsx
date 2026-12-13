import { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { AlertCircle, ArrowRight, Briefcase, ChevronRight, MessagesSquare, Search, ShieldAlert, Sparkles, Ticket as TicketIcon } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { api } from '../../lib/api';
import { useAsync } from '../../lib/hooks';
import { formatINR, timeAgo } from '../../lib/utils';
import { WaveBackdrop } from '../../components/Illustrations';
import { Button, Card, EmptyState, ErrorNotice, LoadingBlock, Pill, StatusBadge } from '../../components/ui/primitives';
import { TicketDetailDrawer } from '../tickets/TicketDetailDrawer';
import { ReadinessBar } from '../tickets/TicketCard';

/** Freelancer "Overview" (dashboard). Everything here is read from the API: nothing is pre-filled. */
export default function FreelancerWorkspace() {
  const navigate = useNavigate();
  const { user } = useAuth();
  const [openTicketId, setOpenTicketId] = useState<string | null>(null);

  const tickets = useAsync(() => api.tickets.list(), []);
  const servers = useAsync(() => api.servers.list(), []);
  const jobs = useAsync(() => api.freelancer.jobs(), []);

  const applied = useMemo(() => new Set((jobs.data ?? []).map((j) => j.ticket.id)), [jobs.data]);
  const openProjects = useMemo(() => (tickets.data ?? []).filter((t) => !applied.has(t.id)), [tickets.data, applied]);
  const pending = (jobs.data ?? []).filter((j) => j.proposal.status === 'pending').length;
  const acceptedCount = (jobs.data ?? []).filter((j) => j.proposal.status === 'accepted').length;
  // Only projects where I am the freelancer (or a collaborator), never ones I own as a client.
  const mine = useMemo(() => (servers.data ?? []).filter((s) => !user || (s.client_id ?? s.owner_id) !== user.id), [servers.data, user]);
  const activeServers = useMemo(() => mine.filter((s) => s.status === 'active' || s.status === 'disputed'), [mine]);

  return (
    <div className="relative overflow-hidden">
      <WaveBackdrop className="absolute inset-x-0 top-0 h-[240px] w-full" />
      <div className="relative mx-auto max-w-[1200px] px-5 pb-16 pt-8 sm:px-8 lg:px-10 lg:pt-10">
        <header className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <p className="inline-flex items-center gap-1.5 rounded-full border border-forest/20 bg-forest-mist px-3 py-1 text-xs font-semibold text-forest">
              <Briefcase className="h-3.5 w-3.5" /> Overview
            </p>
            <h1 className="mt-3 font-display text-[40px] font-bold leading-[1.08] tracking-tight text-forest sm:text-[48px]">Inspect before you commit.</h1>
            <p className="mt-2 max-w-2xl text-base text-muted">Find projects, track your proposals, and plan accepted work with the client.</p>
          </div>
          <Button icon={<Search className="h-4 w-4" />} iconRight={<ArrowRight className="h-4 w-4" />} onClick={() => navigate('/find-work')}>
            Find work
          </Button>
        </header>

        <section className="mt-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-4" aria-label="Freelancer overview">
          <Card className="p-5">
            <p className="text-xs font-semibold uppercase tracking-wide text-muted-soft">Open projects</p>
            <p className="mt-2 font-display text-4xl font-semibold text-forest">{openProjects.length}</p>
            <p className="mt-1 text-xs text-muted">Posted by clients, open for proposals</p>
          </Card>
          <Card className="p-5">
            <p className="text-xs font-semibold uppercase tracking-wide text-muted-soft">Awaiting client</p>
            <p className="mt-2 font-display text-4xl font-semibold text-forest">{pending}</p>
            <p className="mt-1 text-xs text-muted">Proposals you have sent</p>
          </Card>
          <Card className="p-5">
            <p className="text-xs font-semibold uppercase tracking-wide text-muted-soft">Accepted</p>
            <p className="mt-2 font-display text-4xl font-semibold text-forest">{acceptedCount}</p>
            <p className="mt-1 text-xs text-muted">Ready to plan in Workspace</p>
          </Card>
          <Card tone="sand" className="p-5">
            <p className="text-xs font-semibold uppercase tracking-wide text-[#9A5A08]">Active servers</p>
            <p className="mt-2 font-display text-4xl font-semibold text-ink">{activeServers.length}</p>
            <p className="mt-1 text-xs text-muted">Private chats with clients</p>
          </Card>
        </section>

        <div className="mt-8 grid gap-6 lg:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)]">
          <section className="space-y-3" aria-labelledby="open-h">
            <div className="flex items-center justify-between">
              <h2 id="open-h" className="flex items-center gap-2 font-sans text-lg font-bold">
                <Sparkles className="h-5 w-5 text-forest" /> Newest open projects
              </h2>
              <Link to="/find-work" className="inline-flex items-center gap-1 text-sm font-medium text-ink hover:text-forest">
                Find work <ArrowRight className="h-3.5 w-3.5" />
              </Link>
            </div>
            {tickets.error && <ErrorNotice message={tickets.error} onRetry={tickets.reload} />}
            {tickets.loading && !tickets.data && <LoadingBlock label="Loading projects…" />}
            {!tickets.loading && !tickets.error && openProjects.length === 0 && (
              <EmptyState icon={<TicketIcon className="h-5 w-5" />} title="No open projects right now" body="New projects appear here as soon as clients publish them." />
            )}
            <div className="space-y-3">
              {openProjects.slice(0, 4).map((t) => {
                const tbc = t.tbc_count ?? t.counts.tbc ?? (t.counts.unclear ?? 0) + (t.counts.missing ?? 0);
                return (
                  <Card key={t.id} className="p-4 transition-colors hover:border-forest/40">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <h3 className="truncate font-sans text-base font-bold text-ink">{t.title}</h3>
                        <p className="mt-0.5 text-xs text-muted-soft">{t.client_name} · {timeAgo(t.created_at)} · {formatINR(t.budget_min)} – {formatINR(t.budget_max)}</p>
                      </div>
                      <ReadinessBar score={t.readiness_score} />
                    </div>
                    <p className="mt-2 line-clamp-2 text-xs leading-relaxed text-muted">{t.summary}</p>
                    <div className="mt-3 flex flex-wrap items-center gap-2">
                      <StatusBadge status="confirmed" count={t.counts.confirmed} />
                      {tbc > 0 && <Pill tone="amber" className="gap-1"><AlertCircle className="h-3 w-3" /> {tbc} to clarify</Pill>}
                      <Pill tone="neutral">{t.proposals_count} applied</Pill>
                      <Button size="sm" variant="secondary" className="ml-auto" onClick={() => setOpenTicketId(t.id)}>View project</Button>
                    </div>
                  </Card>
                );
              })}
            </div>
          </section>

          <section className="space-y-3" aria-labelledby="servers-h">
            <div className="flex items-center justify-between">
              <h2 id="servers-h" className="flex items-center gap-2 font-sans text-lg font-bold">
                <MessagesSquare className="h-5 w-5 text-forest" /> Active servers
              </h2>
              <Link to="/servers" className="inline-flex items-center gap-1 text-sm font-medium text-ink hover:text-forest">
                All servers <ArrowRight className="h-3.5 w-3.5" />
              </Link>
            </div>
            {servers.error && <ErrorNotice message={servers.error} onRetry={servers.reload} />}
            {servers.loading && !servers.data && <LoadingBlock label="Loading servers…" />}
            {!servers.loading && !servers.error && mine.length === 0 && (
              <EmptyState
                icon={<MessagesSquare className="h-5 w-5" />}
                title="No servers yet"
                body="Once a client accepts your proposal, a private server opens here with general, progress and deliverables channels."
                action={<Button size="sm" onClick={() => navigate('/find-work')}>Find work</Button>}
              />
            )}
            <div className="space-y-2.5">
              {mine.slice(0, 5).map((s) => (
                <Link key={s.id} to={`/servers/${s.id}`} className="group flex items-center gap-3 rounded-2xl border border-line bg-white/75 px-4 py-3.5 shadow-soft transition-colors hover:border-forest/40">
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-sage text-forest"><MessagesSquare className="h-4 w-4" /></span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-semibold text-ink">{s.name}</p>
                    <p className="text-xs text-muted-soft">Client: {s.client_name}</p>
                  </div>
                  <div className="flex items-center gap-1.5">
                    {(s.pending_scope_flags ?? 0) > 0 && <Pill tone="amber" className="gap-1"><ShieldAlert className="h-3 w-3" /> {s.pending_scope_flags} scope</Pill>}
                    <Pill tone={s.status === 'completed' ? 'green' : s.status === 'disputed' ? 'coral' : 'sand'}>{s.status === 'completed' ? 'Completed' : s.status === 'disputed' ? 'Disputed' : 'Active'}</Pill>
                    <ChevronRight className="h-4 w-4 text-muted-soft transition-transform group-hover:translate-x-0.5" />
                  </div>
                </Link>
              ))}
            </div>
          </section>
        </div>
      </div>

      <TicketDetailDrawer ticketId={openTicketId} applicantsHint={tickets.data?.find((t) => t.id === openTicketId)?.proposals_count} onClose={() => setOpenTicketId(null)} onChanged={() => { tickets.reload(); jobs.reload(); }} />
    </div>
  );
}
