import { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  AlertCircle,
  ArrowRight,
  Briefcase,
  ChevronRight,
  FileSearch,
  MessagesSquare,
  ShieldAlert,
  Sparkles,
  Ticket as TicketIcon,
} from 'lucide-react';
import { api } from '../../lib/api';
import { useAsync } from '../../lib/hooks';
import { formatINR, timeAgo } from '../../lib/utils';
import { WaveBackdrop } from '../../components/Illustrations';
import { Button, Card, EmptyState, ErrorNotice, LoadingBlock, Pill, StatusBadge } from '../../components/ui/primitives';
import { TicketDetailDrawer } from '../tickets/TicketDetailDrawer';
import { ReadinessBar } from '../tickets/TicketCard';

export default function FreelancerWorkspace() {
  const navigate = useNavigate();
  const [openTicketId, setOpenTicketId] = useState<string | null>(null);

  const tickets = useAsync(() => api.tickets.list(), []);
  const servers = useAsync(() => api.servers.list(), []);

  const openBriefs = useMemo(() => tickets.data ?? [], [tickets.data]);
  const activeServers = useMemo(
    () => (servers.data ?? []).filter((s) => s.status === 'active' || s.status === 'disputed'),
    [servers.data],
  );

  const tbcHeavyBriefs = useMemo(
    () =>
      openBriefs.filter((t) => {
        const tbc = t.tbc_count ?? t.counts.tbc ?? (t.counts.unclear ?? 0) + (t.counts.missing ?? 0);
        return tbc > 0;
      }),
    [openBriefs],
  );

  const scopeReviewServers = useMemo(
    () => activeServers.filter((s) => (s.pending_scope_flags ?? 0) > 0 || s.status === 'disputed'),
    [activeServers],
  );

  const totalAlerts = scopeReviewServers.length + tbcHeavyBriefs.length;

  return (
    <div className="relative overflow-hidden">
      <WaveBackdrop className="absolute inset-x-0 top-0 h-[240px] w-full" />
      <div className="relative mx-auto max-w-[1200px] px-5 pb-16 pt-8 sm:px-8 lg:px-10 lg:pt-10">
        <header className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <p className="inline-flex items-center gap-1.5 rounded-full border border-forest/20 bg-forest-mist px-3 py-1 text-xs font-semibold text-forest">
              <Briefcase className="h-3.5 w-3.5" /> Freelancer Workspace
            </p>
            <h1 className="mt-3 font-display text-[40px] font-bold leading-[1.08] tracking-tight text-forest sm:text-[48px]">
              Inspect before you commit.
            </h1>
            <p className="mt-2 max-w-2xl text-base text-muted">
              Review verified briefs, spot unconfirmed TBC items with AI Proposal Copilot, and track deliverable milestones cleanly.
            </p>
          </div>
          <div className="flex flex-wrap gap-2.5">
            <Button
              variant="secondary"
              icon={<FileSearch className="h-4 w-4" />}
              onClick={() => {
                if (tbcHeavyBriefs[0]) setOpenTicketId(tbcHeavyBriefs[0].id);
                else navigate('/tickets');
              }}
            >
              Review Unclear Requirements
            </Button>
            <Button icon={<TicketIcon className="h-4 w-4" />} iconRight={<ArrowRight className="h-4 w-4" />} onClick={() => navigate('/tickets')}>
              Browse Open Briefs
            </Button>
          </div>
        </header>

        {/* KPI Cards */}
        <section className="mt-8 grid gap-4 sm:grid-cols-3" aria-label="Freelancer overview">
          <Card className="p-5">
            <p className="text-xs font-semibold uppercase tracking-wide text-muted-soft">Open Briefs & Jobs</p>
            <p className="mt-2 font-display text-4xl font-semibold text-forest">{openBriefs.length}</p>
            <p className="mt-1 text-xs text-muted">Verified client briefs open for bids</p>
          </Card>
          <Card className="p-5">
            <p className="text-xs font-semibold uppercase tracking-wide text-muted-soft">Active Project Servers</p>
            <p className="mt-2 font-display text-4xl font-semibold text-forest">{activeServers.length}</p>
            <p className="mt-1 text-xs text-muted">Live workspaces with milestone tracking</p>
          </Card>
          <Card tone="sand" className="p-5">
            <p className="text-xs font-semibold uppercase tracking-wide text-[#9A5A08]">Clarification & Scope Reviews</p>
            <p className="mt-2 font-display text-4xl font-semibold text-ink">{totalAlerts}</p>
            <p className="mt-1 text-xs text-muted">
              {tbcHeavyBriefs.length} briefs with TBC items · {scopeReviewServers.length} server alerts
            </p>
          </Card>
        </section>

        <div className="mt-8 grid gap-6 lg:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)]">
          {/* Open Briefs needing TBC inspection / response */}
          <section className="space-y-3" aria-labelledby="open-briefs-h">
            <div className="flex items-center justify-between">
              <h2 id="open-briefs-h" className="flex items-center gap-2 font-sans text-lg font-bold">
                <Sparkles className="h-5 w-5 text-forest" />
                Open Briefs to Inspect & Respond
              </h2>
              <Link to="/tickets" className="inline-flex items-center gap-1 text-sm font-medium text-ink hover:text-forest">
                All open briefs <ArrowRight className="h-3.5 w-3.5" />
              </Link>
            </div>

            {tickets.error && <ErrorNotice message={tickets.error} onRetry={tickets.reload} />}
            {tickets.loading && !tickets.data && <LoadingBlock label="Loading open briefs…" />}
            {!tickets.loading && !tickets.error && openBriefs.length === 0 && (
              <EmptyState
                icon={<TicketIcon className="h-5 w-5" />}
                title="No open briefs right now"
                body="New verified client briefs appear here as soon as clients publish them."
              />
            )}

            <div className="space-y-3">
              {openBriefs.slice(0, 4).map((t) => {
                const tbcCount = t.tbc_count ?? t.counts.tbc ?? (t.counts.unclear ?? 0) + (t.counts.missing ?? 0);
                return (
                  <Card key={t.id} className="p-4 transition-colors hover:border-forest/40">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <h3 className="truncate font-sans text-base font-bold text-ink">{t.title}</h3>
                        <p className="mt-0.5 text-xs text-muted-soft">
                          {t.client_name} · {timeAgo(t.created_at)} · {formatINR(t.budget_min)} – {formatINR(t.budget_max)}
                        </p>
                      </div>
                      <ReadinessBar score={t.readiness_score} />
                    </div>
                    <p className="mt-2 line-clamp-2 text-xs leading-relaxed text-muted">{t.summary}</p>
                    <div className="mt-3 flex flex-wrap items-center gap-2">
                      <StatusBadge status="confirmed" count={t.counts.confirmed} />
                      {tbcCount > 0 && (
                        <Pill tone="amber" className="gap-1">
                          <AlertCircle className="h-3 w-3" /> {tbcCount} TBC to clarify
                        </Pill>
                      )}
                      <Button size="sm" variant="secondary" className="ml-auto" onClick={() => setOpenTicketId(t.id)}>
                        Respond to Brief
                      </Button>
                    </div>
                  </Card>
                );
              })}
            </div>
          </section>

          {/* Active Project Servers & Scope Guard Alerts */}
          <section className="space-y-3" aria-labelledby="active-servers-h">
            <div className="flex items-center justify-between">
              <h2 id="active-servers-h" className="flex items-center gap-2 font-sans text-lg font-bold">
                <MessagesSquare className="h-5 w-5 text-forest" />
                Active Project Servers
              </h2>
              <Link to="/servers" className="inline-flex items-center gap-1 text-sm font-medium text-ink hover:text-forest">
                All servers <ArrowRight className="h-3.5 w-3.5" />
              </Link>
            </div>

            {servers.error && <ErrorNotice message={servers.error} onRetry={servers.reload} />}
            {servers.loading && !servers.data && <LoadingBlock label="Loading project servers…" />}
            {!servers.loading && !servers.error && (servers.data ?? []).length === 0 && (
              <EmptyState
                icon={<MessagesSquare className="h-5 w-5" />}
                title="No project servers yet"
                body="Once a client accepts your proposal, a private server opens here with deliverables, chat, and Scope Guard."
                action={<Button size="sm" onClick={() => navigate('/tickets')}>Browse Open Briefs</Button>}
              />
            )}

            <div className="space-y-2.5">
              {(servers.data ?? []).slice(0, 5).map((s) => (
                <Link
                  key={s.id}
                  to={`/servers/${s.id}`}
                  className="group flex items-center gap-3 rounded-2xl border border-line bg-white/75 px-4 py-3.5 shadow-soft transition-colors hover:border-forest/40"
                >
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-sage text-forest">
                    <MessagesSquare className="h-4 w-4" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-semibold text-ink">{s.name}</p>
                    <p className="text-xs text-muted-soft">
                      Client: {s.client_name} · Brief v{s.brief_version ?? 1}
                    </p>
                  </div>
                  <div className="flex items-center gap-1.5">
                    {(s.pending_scope_flags ?? 0) > 0 && (
                      <Pill tone="amber" className="gap-1">
                        <ShieldAlert className="h-3 w-3" /> {s.pending_scope_flags} scope
                      </Pill>
                    )}
                    <Pill tone={s.status === 'completed' ? 'green' : s.status === 'disputed' ? 'coral' : 'sand'}>
                      {s.status === 'completed' ? 'Completed' : s.status === 'disputed' ? 'Disputed' : 'Active'}
                    </Pill>
                    <ChevronRight className="h-4 w-4 text-muted-soft transition-transform group-hover:translate-x-0.5" />
                  </div>
                </Link>
              ))}
            </div>
          </section>
        </div>
      </div>

      <TicketDetailDrawer ticketId={openTicketId} onClose={() => setOpenTicketId(null)} onChanged={tickets.reload} />
    </div>
  );
}
