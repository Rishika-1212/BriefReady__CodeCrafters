import { useState } from 'react';
import { Link } from 'react-router-dom';
import { CalendarClock, CheckCircle2, CircleDashed, ClipboardList, Loader2 } from 'lucide-react';
import { api } from '../../lib/api';
import { useAsync } from '../../lib/hooks';
import { errorMessage, formatDate, formatINR } from '../../lib/utils';
import { Button, Card, Field, Pill } from '../../components/ui/primitives';
import { useToast } from '../../components/ui/Toast';
import type { Milestone, ProjectPlan, ProjectServer, Role } from '../../types';

const MS_LABEL: Record<Milestone['status'], string> = {
  pending: 'Not started',
  in_progress: 'In progress',
  submitted: 'Submitted',
  accepted: 'Accepted',
  revision_requested: 'Revision requested',
};

export const PLAN_STATUS: Record<ProjectPlan['status'], { label: string; tone: 'neutral' | 'amber' | 'green' | 'coral' }> = {
  draft: { label: 'Draft', tone: 'neutral' },
  pending_client: { label: 'Waiting for client', tone: 'amber' },
  accepted: { label: 'Accepted', tone: 'green' },
  changes_requested: { label: 'Changes requested', tone: 'coral' },
};

function findMilestone(server: ProjectServer, deliverableId: string | null | undefined, title: string): Milestone | undefined {
  return server.milestones.find((m) => (deliverableId && m.deliverable_id === deliverableId) || m.title === title);
}

/** Pinned at the top of #progress: the approved plan with live milestone status. */
export function PlanProgressCard({ server, viewRole, onChanged }: { server: ProjectServer; viewRole: Role; onChanged?: () => void }) {
  const toast = useToast();
  const { data: plan, loading, reload } = useAsync(() => api.plans.get(server.id), [server.id]);
  const [feedback, setFeedback] = useState('');
  const [busy, setBusy] = useState(false);

  if (loading && !plan) {
    return (
      <Card className="flex items-center gap-2 p-5 text-sm text-muted">
        <Loader2 className="h-4 w-4 animate-spin" /> Loading plan…
      </Card>
    );
  }

  if (!plan) {
    return (
      <Card tone="sand" className="p-5">
        <p className="flex items-center gap-2 text-sm font-bold">
          <ClipboardList className="h-4 w-4" /> No plan yet
        </p>
        <p className="mt-1 text-sm text-muted">
          {viewRole === 'freelancer'
            ? 'Generate the project plan in your Workspace. Once the client accepts it, it appears here and milestones are tracked.'
            : 'The freelancer is preparing the project plan. It will appear here for your approval.'}
        </p>
        {viewRole === 'freelancer' && (
          <Link to={`/workspace?project=${server.id}`} className="mt-3 inline-flex text-sm font-semibold text-forest hover:underline">
            Open Workspace
          </Link>
        )}
      </Card>
    );
  }

  const decide = async (action: 'accept' | 'request_changes') => {
    setBusy(true);
    try {
      await api.plans.respond(server.id, action, feedback);
      toast.success(action === 'accept' ? 'Plan accepted. Milestones are now tracked here.' : 'Sent your feedback to the freelancer.');
      setFeedback('');
      reload();
      onChanged?.();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const allMs = plan.months.flatMap((m) => m.milestones);
  const done = allMs.filter((pm) => findMilestone(server, pm.deliverable_id, pm.title)?.status === 'accepted').length;
  const pct = allMs.length ? Math.round((done / allMs.length) * 100) : 0;
  const st = PLAN_STATUS[plan.status];

  return (
    <Card className="p-5">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="flex items-center gap-2 font-sans text-base font-bold">
          <ClipboardList className="h-4 w-4 text-forest" /> Project plan v{plan.version}
        </h3>
        <Pill tone={st.tone}>{st.label}</Pill>
        <span className="ml-auto text-sm font-bold">{formatINR(plan.final_cost)}</span>
      </div>
      <p className="mt-1 text-xs text-muted">
        {plan.months.length} month{plan.months.length === 1 ? '' : 's'} · {plan.cost.hours} estimated hours
      </p>

      {plan.status === 'accepted' && (
        <div className="mt-3">
          <div className="flex items-center justify-between text-xs text-muted">
            <span>{done} of {allMs.length} milestones accepted</span>
            <span className="font-semibold text-ink">{pct}%</span>
          </div>
          <div className="mt-1 h-2 overflow-hidden rounded-full bg-[#E6E3D6]">
            <div className="h-full rounded-full bg-ok" style={{ width: `${pct}%` }} />
          </div>
        </div>
      )}

      {plan.status === 'changes_requested' && plan.client_feedback && (
        <p className="mt-3 rounded-xl border border-[#EFCFC8] bg-blush px-3 py-2 text-sm">Client feedback: {plan.client_feedback}</p>
      )}

      {viewRole === 'client' && plan.status === 'pending_client' && (
        <div className="mt-4 space-y-3 rounded-xl border border-[#F0DDB8] bg-[#FBF0DC] p-4">
          <p className="text-sm font-semibold">The freelancer sent this plan for your approval.</p>
          {plan.plan_note && <p className="text-xs text-muted"><b className="text-ink">Approach:</b> {plan.plan_note}</p>}
          {plan.cost_note && <p className="text-xs text-muted"><b className="text-ink">Pricing:</b> {plan.cost_note}</p>}
          <Field label="Feedback (required if you ask for changes)">
            <textarea className="field min-h-[70px]" value={feedback} onChange={(e) => setFeedback(e.target.value)} />
          </Field>
          <div className="flex flex-wrap gap-2">
            <Button loading={busy} icon={<CheckCircle2 className="h-4 w-4" />} onClick={() => void decide('accept')}>Accept plan and price</Button>
            <Button variant="secondary" disabled={busy || feedback.trim().length < 5} onClick={() => void decide('request_changes')}>Request changes</Button>
          </div>
        </div>
      )}

      <ol className="mt-4 space-y-3">
        {plan.months.map((m) => (
          <li key={m.month} className="rounded-xl border border-line bg-white/70 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-sm font-bold">Month {m.month}: {m.title}</p>
              <span className="inline-flex items-center gap-1 text-[11px] text-muted">
                <CalendarClock className="h-3 w-3" /> {formatDate(m.start_date)} to {formatDate(m.end_date)}
              </span>
            </div>
            <ul className="mt-2 space-y-1.5">
              {m.milestones.map((pm) => {
                const live = findMilestone(server, pm.deliverable_id, pm.title);
                const status = live?.status ?? 'pending';
                return (
                  <li key={pm.id} className="flex items-center gap-2 text-sm">
                    {status === 'accepted' ? <CheckCircle2 className="h-4 w-4 shrink-0 text-ok" /> : <CircleDashed className="h-4 w-4 shrink-0 text-muted-soft" />}
                    <span className="min-w-0 flex-1 truncate">{pm.title}</span>
                    <span className="text-[11px] text-muted">{formatDate(pm.due_date)}</span>
                    <Pill tone={status === 'accepted' ? 'green' : status === 'submitted' ? 'amber' : status === 'revision_requested' ? 'coral' : 'neutral'}>
                      {plan.status === 'accepted' ? MS_LABEL[status] : 'Planned'}
                    </Pill>
                  </li>
                );
              })}
              {m.milestones.length === 0 && <li className="text-xs text-muted">No milestone this month. Work continues on: {m.tasks.map((t) => t.title).join(', ')}</li>}
            </ul>
          </li>
        ))}
      </ol>
    </Card>
  );
}
