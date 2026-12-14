import { useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { CheckCircle2, ChevronDown, ClipboardList, FolderKanban, MessagesSquare, Sparkles } from 'lucide-react';
import { api } from '../../lib/api';
import { useAsync } from '../../lib/hooks';
import { buildSummary } from '../../lib/planner';
import { cn, errorMessage, formatINR, timeAgo } from '../../lib/utils';
import { Button, Card, EmptyState, ErrorNotice, LoadingBlock, Pill } from '../../components/ui/primitives';
import { useToast } from '../../components/ui/Toast';
import type { FreelancerJob, PlanSummary, PlanSummaryItem, ProjectPlan } from '../../types';
import { BuildAssets } from '../plan/BuildAssets';
import { PlanEditor } from '../plan/PlanEditor';

type TileKey = 'confirmed' | 'unclear' | 'missing' | 'deliverables';

const TILES: Array<{ key: TileKey; label: string; tone: string }> = [
  { key: 'confirmed', label: 'Confirmed', tone: 'text-ok' },
  { key: 'unclear', label: 'Unclear', tone: 'text-[#B86A0C]' },
  { key: 'missing', label: 'Missing', tone: 'text-bad' },
  { key: 'deliverables', label: 'Deliverables', tone: 'text-forest' },
];

function SummaryTiles({ summary, onAsk, asking }: { summary: PlanSummary; onAsk?: () => void; asking?: boolean }) {
  const [open, setOpen] = useState<TileKey | null>(null);
  const list: PlanSummaryItem[] = open ? summary[open] : [];
  return (
    <div>
      <p className="text-sm text-muted">{summary.headline}</p>
      <div className="mt-3 grid grid-cols-2 gap-3 md:grid-cols-4">
        {TILES.map((t) => (
          <button
            key={t.key}
            onClick={() => setOpen(open === t.key ? null : t.key)}
            aria-expanded={open === t.key}
            className={cn('rounded-2xl border bg-white/80 p-4 text-left transition-colors hover:border-forest/40', open === t.key ? 'border-forest' : 'border-line')}
          >
            <p className="text-xs font-semibold text-muted">{t.label}</p>
            <p className={cn('mt-1 font-display text-3xl font-semibold', t.tone)}>
              <span className="sr-only">{t.label} </span>({summary[t.key].length})
            </p>
            <ChevronDown className={cn('mt-1 h-4 w-4 text-muted-soft transition-transform', open === t.key && 'rotate-180')} />
          </button>
        ))}
      </div>
      {onAsk && summary.unclear.length + summary.missing.length > 0 && (
        <div className="mt-3 flex flex-wrap items-center gap-3 rounded-2xl border border-[#F0DDB8] bg-[#FBF0DC] px-4 py-3 text-sm text-[#7A4A08]">
          <span className="flex-1">{summary.unclear.length} unclear and {summary.missing.length} missing items. Only you can see this breakdown; ask the client to clarify them in the project server.</span>
          <Button size="sm" variant="secondary" loading={asking} onClick={onAsk}>Ask the client to clarify</Button>
        </div>
      )}
      {open && (
        <ul className="mt-3 space-y-2 rounded-2xl border border-line bg-white/70 p-4">
          {list.length === 0 && <li className="text-sm text-muted">Nothing here.</li>}
          {list.map((i) => (
            <li key={i.id} className="text-sm">
              <span className="font-semibold">{i.title}</span>
              {i.detail && <span className="text-muted"> — {i.detail}</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function ProjectWorkspace({ job }: { job: FreelancerJob }) {
  const toast = useToast();
  const serverId = job.server_id as string;
  const server = useAsync(() => api.servers.get(serverId), [serverId]);
  const planState = useAsync(async () => {
    await api.plans.ensureChannels(serverId).catch(() => undefined);
    return api.plans.get(serverId);
  }, [serverId]);
  const [generating, setGenerating] = useState(false);
  const [asking, setAsking] = useState(false);

  const plan = planState.data;
  const setPlan = (p: ProjectPlan) => planState.setData(p);
  const proposal = job.proposal;
  const previewSummary = useMemo(() => (server.data ? buildSummary(server.data.brief) : null), [server.data]);

  const generate = async () => {
    setGenerating(true);
    try {
      setPlan(await api.plans.generate(serverId));
      toast.success('Summary and plan generated from the brief.');
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setGenerating(false);
    }
  };

  // The freelancer sees confirmed / unclear / missing; the client never does. This turns the gaps into questions for the client.
  const askClient = async (summary: PlanSummary) => {
    const general = server.data?.channels.find((c) => c.kind === 'general');
    if (!general) {
      toast.error('The #general channel is not available yet.');
      return;
    }
    const lines = (title: string, items: PlanSummaryItem[]) => (items.length ? [`${title}:`, ...items.map((i) => `- ${i.title}${i.detail ? `: ${i.detail}` : ''}`), ''] : []);
    const body = ['Hi! Before I finalise the plan, could you please clarify the points below?', '', ...lines('Not clear yet', summary.unclear), ...lines('Not mentioned yet', summary.missing)].join('\n').trim();
    setAsking(true);
    try {
      await api.servers.sendMessage(general.id, { body });
      toast.success('Your questions were posted in #general for the client.');
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setAsking(false);
    }
  };

  return (
    <div className="space-y-6">
      <Card className="p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="font-sans text-xl font-bold">{job.ticket.title}</h2>
            <p className="mt-0.5 text-xs text-muted-soft">Client: {job.ticket.client_name} · accepted {timeAgo(proposal.created_at)}</p>
          </div>
          <Link to={`/servers/${serverId}`} className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line bg-white px-3 text-xs font-semibold hover:bg-sage">
            <MessagesSquare className="h-3.5 w-3.5" /> Private server
          </Link>
        </div>
        <div className="mt-4 rounded-2xl bg-sage p-4">
          <p className="flex items-center gap-2 text-sm font-bold"><CheckCircle2 className="h-4 w-4 text-ok" /> Your accepted proposal</p>
          <p className="mt-1 text-sm">{formatINR(proposal.price)} · {proposal.timeline_days} days</p>
          <p className="mt-1 whitespace-pre-line text-sm text-muted">{proposal.note}</p>
          {proposal.assumptions && proposal.assumptions.length > 0 && (
            <ul className="mt-2 list-disc pl-5 text-xs text-muted">{proposal.assumptions.map((a) => <li key={a}>{a}</li>)}</ul>
          )}
        </div>
      </Card>

      <section aria-labelledby="req-h">
        <h3 id="req-h" className="mb-3 flex items-center gap-2 font-sans text-lg font-bold"><ClipboardList className="h-5 w-5 text-forest" /> What the client wants</h3>
        {(server.loading || planState.loading) && !plan && !server.data && <LoadingBlock label="Opening project…" />}
        {server.error && <ErrorNotice message={server.error} onRetry={server.reload} />}
        {planState.error && <ErrorNotice message={planState.error} onRetry={planState.reload} />}
        {plan ? (
          <SummaryTiles summary={plan.summary} onAsk={() => void askClient(plan.summary)} asking={asking} />
        ) : (
          server.data &&
          previewSummary && (
            <Card tone="sand" className="p-5">
              <p className="text-sm">
                The brief has <b>{previewSummary.confirmed.length}</b> confirmed, <b>{previewSummary.unclear.length}</b> unclear and <b>{previewSummary.missing.length}</b> missing requirements and <b>{previewSummary.deliverables.length}</b> deliverables.
              </p>
              <p className="mt-1 text-sm text-muted">Generate a summary and a month-by-month plan with timestamps, milestones and a cost estimate. You can change anything before the client sees it.</p>
              <Button className="mt-3" icon={<Sparkles className="h-4 w-4" />} loading={generating} onClick={() => void generate()}>
                Generate summary and plan
              </Button>
            </Card>
          )
        )}
      </section>

      {plan && (
        <>
          <PlanEditor plan={plan} agreedPrice={proposal.price} onPlan={setPlan} />
          <BuildAssets plan={plan} onPlan={setPlan} />
        </>
      )}
    </div>
  );
}

export default function WorkspacePage() {
  const jobs = useAsync(() => api.freelancer.jobs(), []);
  const [params, setParams] = useSearchParams();

  const accepted = useMemo(
    () => (jobs.data ?? []).filter((j) => j.proposal.status === 'accepted' && j.server_id),
    [jobs.data],
  );
  const selected = accepted.find((j) => j.server_id === params.get('project')) ?? accepted[0] ?? null;

  return (
    <div className="mx-auto max-w-[1200px] px-5 pb-20 pt-8 sm:px-8">
      <h1 className="font-display text-[40px] font-semibold leading-tight text-forest">Workspace</h1>
      <p className="mt-1 max-w-2xl text-muted">Pick an accepted project, review what the client wants, shape the plan and price, and send it for approval.</p>

      <div className="mt-6">
        {jobs.error && <ErrorNotice message={jobs.error} onRetry={jobs.reload} />}
        {jobs.loading && !jobs.data && <LoadingBlock label="Loading your accepted projects…" />}
        {jobs.data && accepted.length === 0 && (
          <EmptyState
            icon={<FolderKanban className="h-5 w-5" />}
            title="No accepted projects yet"
            body="When a client accepts one of your proposals, the project shows up here with its brief, your proposal and the planning tools."
            action={<Link to="/find-work"><Button>Find work</Button></Link>}
          />
        )}
        {selected && (
          <div className="grid gap-6 lg:grid-cols-[280px_minmax(0,1fr)]">
            <nav aria-label="Accepted projects" className="space-y-2 lg:sticky lg:top-6 lg:self-start">
              <p className="px-1 text-xs font-bold uppercase tracking-wide text-muted-soft">Accepted projects ({accepted.length})</p>
              {accepted.map((j) => {
                const active = j.server_id === selected.server_id;
                return (
                  <button
                    key={j.ticket.id}
                    onClick={() => setParams({ project: j.server_id as string })}
                    aria-current={active ? 'true' : undefined}
                    className={cn('w-full rounded-2xl border bg-white/80 p-3.5 text-left shadow-soft transition-colors', active ? 'border-forest' : 'border-line hover:border-forest/40')}
                  >
                    <p className="truncate text-sm font-bold">{j.ticket.title}</p>
                    <p className="mt-0.5 text-xs text-muted">{j.ticket.client_name}</p>
                    <div className="mt-2 flex flex-wrap items-center gap-1.5">
                      <Pill tone="green">{formatINR(j.proposal.price)}</Pill>
                      <Pill tone="sand">{j.proposal.timeline_days} days</Pill>
                    </div>
                  </button>
                );
              })}
            </nav>
            <ProjectWorkspace key={selected.server_id} job={selected} />
          </div>
        )}
      </div>
    </div>
  );
}
