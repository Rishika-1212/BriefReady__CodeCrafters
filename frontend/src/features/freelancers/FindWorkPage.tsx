import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Briefcase, CalendarClock, CheckCircle2, Clock, MessagesSquare, Search as SearchIcon, Send, Ticket as TicketIcon, Users } from 'lucide-react';
import { api } from '../../lib/api';
import { SKILL_OPTIONS } from '../../lib/analysis';
import { useAsync, useDebounced } from '../../lib/hooks';
import { cn, errorMessage, formatDate, formatINR, timeAgo } from '../../lib/utils';
import { Button, Card, EmptyState, ErrorNotice, LoadingBlock, Pill, Segmented } from '../../components/ui/primitives';
import { useToast } from '../../components/ui/Toast';
import type { FreelancerJob } from '../../types';
import { TicketCard, budgetText } from '../tickets/TicketCard';
import { TicketDetailDrawer } from '../tickets/TicketDetailDrawer';

type View = 'search' | 'applied' | 'accepted';
type Sort = 'newest' | 'readiness' | 'budget';

export function applicantsText(others: number): string {
  if (others <= 0) return 'No other freelancers have applied';
  return `${others} other freelancer${others === 1 ? ' has' : 's have'} applied`;
}

function JobCard({ job, onOpen, onChanged }: { job: FreelancerJob; onOpen: () => void; onChanged: () => void }) {
  const navigate = useNavigate();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const { ticket, proposal } = job;
  const accepted = proposal.status === 'accepted';
  const awaitingMe = proposal.status === 'accepted_pending_confirmation';

  const respond = async (confirm: boolean) => {
    setBusy(true);
    try {
      if (confirm) {
        await api.tickets.confirmProposal(proposal.id);
        toast.success('Confirmed. Your private server is ready.');
      } else {
        await api.tickets.declineProposal(proposal.id);
        toast.success('Proposal declined.');
      }
      onChanged();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const openServer = async () => {
    if (!job.server_id) return;
    setBusy(true);
    try {
      await api.plans.ensureChannels(job.server_id);
      navigate(`/servers/${job.server_id}`);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card className="p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="font-sans text-base font-bold">{ticket.title}</h3>
            <Pill tone={accepted ? 'green' : proposal.status === 'rejected' || proposal.status === 'expired' ? 'coral' : 'amber'}>
              {accepted ? 'Accepted' : awaitingMe ? 'Client accepted: confirm to start' : proposal.status === 'rejected' ? 'Not selected' : proposal.status === 'expired' ? 'Confirmation expired' : 'Awaiting client'}
            </Pill>
          </div>
          <p className="mt-0.5 text-xs text-muted-soft">{ticket.client_name} · you applied {timeAgo(proposal.created_at)}</p>
        </div>
        <div className="text-right text-sm">
          <p className="font-bold">{formatINR(proposal.price)}</p>
          <p className="text-xs text-muted">{proposal.timeline_days} days · budget {budgetText(ticket)}</p>
        </div>
      </div>
      <p className="mt-3 line-clamp-2 text-[13px] leading-relaxed text-muted">{ticket.summary}</p>
      <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-line pt-3">
        <span className="inline-flex items-center gap-1 text-xs text-muted"><Users className="h-3.5 w-3.5" /> {applicantsText(job.other_applicants)}</span>
        <span className="inline-flex items-center gap-1 text-xs text-muted"><CalendarClock className="h-3.5 w-3.5" /> {formatDate(ticket.deadline)}</span>
        <div className="ml-auto flex flex-wrap gap-2">
          <Button size="sm" variant="secondary" onClick={onOpen}>View proposal</Button>
          {awaitingMe && (
            <>
              <Button size="sm" loading={busy} onClick={() => void respond(true)}>Confirm &amp; start</Button>
              <Button size="sm" variant="ghost" className="text-bad" disabled={busy} onClick={() => void respond(false)}>Decline</Button>
            </>
          )}
          {accepted && job.server_id && (
            <>
              <Button size="sm" variant="soft" icon={<Briefcase className="h-3.5 w-3.5" />} onClick={() => navigate(`/workspace?project=${job.server_id}`)}>Plan in Workspace</Button>
              <Button size="sm" icon={<MessagesSquare className="h-3.5 w-3.5" />} loading={busy} onClick={() => void openServer()}>Open private server</Button>
            </>
          )}
        </div>
      </div>
    </Card>
  );
}

export default function FindWorkPage() {
  const [view, setView] = useState<View>('search');
  const [q, setQ] = useState('');
  const [skill, setSkill] = useState('');
  const [minB, setMinB] = useState('');
  const [maxB, setMaxB] = useState('');
  const [sort, setSort] = useState<Sort>('newest');
  const [openId, setOpenId] = useState<string | null>(null);
  const dq = useDebounced(q, 300);
  const dmin = useDebounced(minB, 400);
  const dmax = useDebounced(maxB, 400);

  const open = useAsync(
    () => api.tickets.list({ q: dq || undefined, skill: skill || undefined, budget_min: dmin ? Number(dmin) : undefined, budget_max: dmax ? Number(dmax) : undefined }),
    [dq, skill, dmin, dmax],
  );
  const jobs = useAsync(() => api.freelancer.jobs(), []);

  const reload = () => {
    open.reload();
    jobs.reload();
  };

  const appliedIds = useMemo(() => new Set((jobs.data ?? []).map((j) => j.ticket.id)), [jobs.data]);
  const applied = useMemo(() => (jobs.data ?? []).filter((j) => j.proposal.status !== 'accepted'), [jobs.data]);
  const accepted = useMemo(() => (jobs.data ?? []).filter((j) => j.proposal.status === 'accepted'), [jobs.data]);

  const rows = useMemo(() => {
    const list = (open.data ?? []).filter((t) => !appliedIds.has(t.id));
    if (sort === 'readiness') list.sort((a, b) => b.readiness_score - a.readiness_score);
    else if (sort === 'budget') list.sort((a, b) => b.budget_max - a.budget_max);
    else list.sort((a, b) => +new Date(b.created_at) - +new Date(a.created_at));
    return list;
  }, [open.data, appliedIds, sort]);

  const skillOptions = useMemo(() => {
    const fromData = (open.data ?? []).flatMap((t) => t.skills);
    return Array.from(new Set([...fromData, ...SKILL_OPTIONS])).sort();
  }, [open.data]);

  const filtered = Boolean(q || skill || minB || maxB);
  const clear = () => {
    setQ('');
    setSkill('');
    setMinB('');
    setMaxB('');
  };
  const applicantsHint = useMemo(() => {
    const map = new Map<string, number>();
    (open.data ?? []).forEach((t) => map.set(t.id, t.proposals_count));
    return map;
  }, [open.data]);

  const openJob = jobs.data?.find((j) => j.ticket.id === openId);

  return (
    <div className="mx-auto max-w-[1180px] px-5 pb-20 pt-8 sm:px-8">
      <h1 className="font-display text-[40px] font-semibold leading-tight text-forest">Find Work</h1>
      <p className="mt-1 max-w-2xl text-muted">Browse projects clients have posted, see how many others applied, and follow your proposals through to acceptance.</p>

      <div className="mt-5">
        <Segmented<View>
          label="Work filter"
          value={view}
          onChange={setView}
          options={[
            { value: 'search', label: 'Search', count: rows.length },
            { value: 'applied', label: 'Applied', count: applied.length },
            { value: 'accepted', label: 'Accepted', count: accepted.length },
          ]}
        />
      </div>

      {view === 'search' && (
        <>
          <Card className="mt-5 grid gap-3 p-4 md:grid-cols-[minmax(0,1.6fr)_repeat(3,minmax(0,1fr))_auto]">
            <div className="relative">
              <SearchIcon className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-soft" />
              <input className="field !pl-10" placeholder="Search projects" aria-label="Search projects" value={q} onChange={(e) => setQ(e.target.value)} />
            </div>
            <select className="field" aria-label="Filter by skill" value={skill} onChange={(e) => setSkill(e.target.value)}>
              <option value="">Any skill</option>
              {skillOptions.map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
            <input className="field" inputMode="numeric" placeholder="Min budget ₹" aria-label="Minimum budget" value={minB} onChange={(e) => setMinB(e.target.value.replace(/[^\d]/g, ''))} />
            <input className="field" inputMode="numeric" placeholder="Max budget ₹" aria-label="Maximum budget" value={maxB} onChange={(e) => setMaxB(e.target.value.replace(/[^\d]/g, ''))} />
            <select className="field" aria-label="Sort projects" value={sort} onChange={(e) => setSort(e.target.value as Sort)}>
              <option value="newest">Newest</option>
              <option value="readiness">Most ready</option>
              <option value="budget">Highest budget</option>
            </select>
          </Card>
          <div className="mt-5">
            {open.error && <ErrorNotice message={open.error} onRetry={open.reload} />}
            {open.loading && !open.data && <LoadingBlock label="Loading open projects…" />}
            {open.data && rows.length === 0 && (
              <EmptyState
                icon={<TicketIcon className="h-5 w-5" />}
                title={filtered ? 'No projects match these filters' : 'No open projects right now'}
                body={filtered ? 'Try a different skill or widen the budget range.' : 'Projects appear here as soon as clients publish them.'}
                action={filtered ? <Button variant="secondary" onClick={clear}>Clear filters</Button> : undefined}
              />
            )}
            <div className="grid gap-4 md:grid-cols-2">
              {rows.map((t) => <TicketCard key={t.id} ticket={t} onOpen={() => setOpenId(t.id)} />)}
            </div>
          </div>
        </>
      )}

      {view !== 'search' && (
        <div className="mt-5 space-y-4">
          {jobs.error && <ErrorNotice message={jobs.error} onRetry={jobs.reload} />}
          {jobs.loading && !jobs.data && <LoadingBlock label="Loading your proposals…" />}
          {jobs.data && (view === 'applied' ? applied : accepted).length === 0 && (
            <EmptyState
              icon={view === 'applied' ? <Send className="h-5 w-5" /> : <CheckCircle2 className="h-5 w-5" />}
              title={view === 'applied' ? 'No pending applications' : 'Nothing accepted yet'}
              body={view === 'applied' ? 'Proposals you send show up here while the client decides.' : 'When a client accepts your proposal, the project moves here and a private server opens.'}
              action={<Button variant="secondary" onClick={() => setView('search')}>Search projects</Button>}
            />
          )}
          {(view === 'applied' ? applied : accepted).map((j) => <JobCard key={j.ticket.id} job={j} onOpen={() => setOpenId(j.ticket.id)} onChanged={reload} />)}
        </div>
      )}

      <p className={cn('mt-8 flex items-center gap-1.5 text-xs text-muted-soft', view !== 'search' && 'hidden')}>
        <Clock className="h-3.5 w-3.5" /> Projects you applied to are listed under Applied, not here.
      </p>

      <TicketDetailDrawer
        ticketId={openId}
        applicantsHint={openId ? (openJob ? openJob.other_applicants + 1 : applicantsHint.get(openId)) : undefined}
        onClose={() => setOpenId(null)}
        onChanged={reload}
      />
    </div>
  );
}
