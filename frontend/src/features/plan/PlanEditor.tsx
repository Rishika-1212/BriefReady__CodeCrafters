import { useEffect, useMemo, useState } from 'react';
import { CalendarClock, Lock, Plus, RefreshCw, Send, Trash2 } from 'lucide-react';
import { api, getApiMode } from '../../lib/api';
import { estimateCost, newTask, normalizeMonths, planDiffers, unresolvedCount, validatePlanNotes } from '../../lib/planner';
import { errorMessage, formatINR, uid } from '../../lib/utils';
import { Button, Card, Field, Pill } from '../../components/ui/primitives';
import { useToast } from '../../components/ui/Toast';
import type { PlanMonth, ProjectPlan } from '../../types';
import { PLAN_STATUS } from './PlanProgressCard';

/** Month-by-month plan with live cost estimate. Changing the plan or the price requires an explanation. */
export function PlanEditor({
  plan,
  agreedPrice,
  onPlan,
}: {
  plan: ProjectPlan;
  /** What the client accepted in the proposal, shown for reference. */
  agreedPrice: number;
  onPlan: (p: ProjectPlan) => void;
}) {
  const toast = useToast();
  const locked = plan.status === 'pending_client' || plan.status === 'accepted';
  const [months, setMonths] = useState<PlanMonth[]>(plan.months);
  const [finalCost, setFinalCost] = useState(String(plan.final_cost));
  const [planNote, setPlanNote] = useState(plan.plan_note);
  const [costNote, setCostNote] = useState(plan.cost_note);
  const [errors, setErrors] = useState<{ plan_note?: string; cost_note?: string; plan?: string }>({});
  const [busy, setBusy] = useState<'save' | 'send' | 'regen' | null>(null);

  useEffect(() => {
    setMonths(plan.months);
    setFinalCost(String(plan.final_cost));
    setPlanNote(plan.plan_note);
    setCostNote(plan.cost_note);
    setErrors({});
  }, [plan.id, plan.version, plan.updated_at, plan.status]); // eslint-disable-line react-hooks/exhaustive-deps

  const unresolved = unresolvedCount(plan.summary);
  const estimate = useMemo(() => estimateCost(months, unresolved), [months, unresolved]);
  const planChanged = useMemo(() => planDiffers(months, plan.baseline), [months, plan.baseline]);
  const price = Number(finalCost) || 0;
  const priceChanged = Math.round(price) !== Math.round(estimate.total);

  /** Any change to the structure re-estimates the cost, so the asking price follows it. */
  const edit = (next: PlanMonth[]) => {
    const normalized = normalizeMonths(next);
    setMonths(normalized);
    setFinalCost(String(estimateCost(normalized, unresolved).total));
  };

  const patchMonth = (idx: number, patch: Partial<PlanMonth>) => edit(months.map((m, i) => (i === idx ? { ...m, ...patch } : m)));

  const addMonth = () => {
    if (months.length >= 12) return;
    edit([...months, { month: months.length + 1, title: `Build phase ${months.length}`, focus: 'New work', start_date: '', end_date: '', tasks: [newTask()], milestones: [] }]);
  };

  const validate = (): boolean => {
    const errs: typeof errors = validatePlanNotes(plan, months, price, planNote, costNote, estimate);
    if (months.some((m) => m.tasks.length === 0)) errs.plan = 'Every month needs at least one task.';
    else if (months.some((m) => m.tasks.some((t) => !t.title.trim() || !(Number(t.hours) > 0)))) errs.plan = 'Every task needs a name and hours above zero.';
    else if (price <= 0) errs.plan = 'Enter your price.';
    setErrors(errs);
    return Object.keys(errs).length === 0;
  };

  const payload = () => ({ months, final_cost: price, plan_note: planNote.trim(), cost_note: costNote.trim() });

  const run = async (kind: 'save' | 'send') => {
    if (kind === 'send' && !validate()) return;
    setBusy(kind);
    try {
      const saved = kind === 'send' ? await api.plans.submit(plan.server_id, payload()) : await api.plans.save(plan.server_id, payload());
      onPlan(saved);
      toast.success(kind === 'send' ? 'Plan sent to the client. It is also posted in #progress.' : 'Draft saved.');
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };

  const regenerate = async () => {
    if (!window.confirm('Regenerate the plan from the brief? Your edits to this draft will be replaced.')) return;
    setBusy('regen');
    try {
      onPlan(await api.plans.generate(plan.server_id));
      toast.success('Plan regenerated from the brief.');
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };

  const st = PLAN_STATUS[plan.status];

  const simulateClient = async (action: 'accept' | 'request_changes') => {
    try {
      onPlan(await api.plans.respond(plan.server_id, action, action === 'accept' ? '' : 'Please trim the scope of month 1 and explain the buffer.'));
      toast.success(action === 'accept' ? 'Demo: the client accepted your plan.' : 'Demo: the client asked for changes.');
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="font-sans text-lg font-bold">Delivery plan</h3>
        <Pill tone={st.tone}>{st.label}</Pill>
        <span className="text-xs text-muted">v{plan.version}</span>
        {!locked && (
          <Button size="sm" variant="ghost" className="ml-auto" icon={<RefreshCw className="h-3.5 w-3.5" />} loading={busy === 'regen'} onClick={() => void regenerate()}>
            Regenerate
          </Button>
        )}
      </div>

      {locked && (
        <p className="flex items-center gap-2 rounded-xl border border-line bg-white/70 px-3 py-2 text-sm text-muted">
          <Lock className="h-4 w-4 shrink-0" />
          {plan.status === 'pending_client' ? 'Sent to the client. The plan is locked until they respond.' : 'The client accepted this plan. It is now tracked in #progress.'}
        </p>
      )}
      {plan.status === 'pending_client' && getApiMode() === 'demo' && (
        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-dashed border-line bg-sand px-3 py-2 text-xs">
          <span className="font-semibold">Demo only: the client side is not connected.</span>
          <Button size="sm" variant="secondary" onClick={() => void simulateClient('accept')}>Simulate: client accepts</Button>
          <Button size="sm" variant="ghost" onClick={() => void simulateClient('request_changes')}>Simulate: client asks for changes</Button>
        </div>
      )}
      {plan.status === 'changes_requested' && plan.client_feedback && (
        <p className="rounded-xl border border-[#EFCFC8] bg-blush px-3 py-2 text-sm"><b>Client feedback:</b> {plan.client_feedback}</p>
      )}

      <ol className="space-y-4">
        {months.map((m, mi) => {
          const hours = m.tasks.reduce((n, t) => n + (Number(t.hours) || 0), 0);
          return (
            <li key={m.month}>
              <Card className="p-4">
                <div className="flex flex-wrap items-start gap-3">
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-forest text-sm font-bold text-white">{m.month}</span>
                  <div className="min-w-0 flex-1 space-y-2">
                    <input className="field" disabled={locked} aria-label={`Month ${m.month} title`} value={m.title} onChange={(e) => patchMonth(mi, { title: e.target.value })} />
                    <p className="inline-flex items-center gap-1 text-xs text-muted">
                      <CalendarClock className="h-3.5 w-3.5" /> {m.start_date || 'Dates set on save'} to {m.end_date || ''} · {hours} h · {formatINR(hours * estimate.hourly_rate)}
                    </p>
                  </div>
                  {!locked && months.length > 1 && (
                    <Button size="sm" variant="ghost" className="text-bad" aria-label={`Remove month ${m.month}`} icon={<Trash2 className="h-3.5 w-3.5" />} onClick={() => edit(months.filter((_, i) => i !== mi))} />
                  )}
                </div>

                <div className="mt-3 space-y-2">
                  <p className="text-[11px] font-bold uppercase tracking-wide text-muted-soft">What gets done</p>
                  {m.tasks.map((t, ti) => (
                    <div key={t.id} className="flex items-center gap-2">
                      <input
                        className="field flex-1"
                        disabled={locked}
                        aria-label="Task"
                        value={t.title}
                        onChange={(e) => patchMonth(mi, { tasks: m.tasks.map((x, i) => (i === ti ? { ...x, title: e.target.value } : x)) })}
                      />
                      <input
                        className="field !w-20 text-right"
                        disabled={locked}
                        inputMode="numeric"
                        aria-label="Hours"
                        value={t.hours}
                        onChange={(e) => patchMonth(mi, { tasks: m.tasks.map((x, i) => (i === ti ? { ...x, hours: Number(e.target.value.replace(/[^\d]/g, '')) || 0 } : x)) })}
                      />
                      <span className="text-xs text-muted">h</span>
                      {!locked && (
                        <button aria-label="Remove task" className="rounded-lg p-1.5 text-muted-soft hover:bg-black/5 hover:text-bad" onClick={() => patchMonth(mi, { tasks: m.tasks.filter((_, i) => i !== ti) })}>
                          <Trash2 className="h-4 w-4" />
                        </button>
                      )}
                    </div>
                  ))}
                  {!locked && (
                    <Button size="sm" variant="ghost" icon={<Plus className="h-3.5 w-3.5" />} onClick={() => patchMonth(mi, { tasks: [...m.tasks, newTask()] })}>
                      Add task
                    </Button>
                  )}
                </div>

                <div className="mt-3 space-y-2">
                  <p className="text-[11px] font-bold uppercase tracking-wide text-muted-soft">Milestones to hit</p>
                  {m.milestones.length === 0 && <p className="text-xs text-muted">No milestone this month.</p>}
                  {m.milestones.map((ms, si) => (
                    <div key={ms.id} className="flex items-center gap-2">
                      <input
                        className="field flex-1"
                        disabled={locked}
                        aria-label="Milestone"
                        value={ms.title}
                        onChange={(e) => patchMonth(mi, { milestones: m.milestones.map((x, i) => (i === si ? { ...x, title: e.target.value } : x)) })}
                      />
                      <input
                        type="date"
                        className="field !w-40"
                        disabled={locked}
                        aria-label="Milestone due date"
                        value={ms.due_date}
                        min={m.start_date || undefined}
                        max={m.end_date || undefined}
                        onChange={(e) => patchMonth(mi, { milestones: m.milestones.map((x, i) => (i === si ? { ...x, due_date: e.target.value || x.due_date } : x)) })}
                      />
                      {!locked && (
                        <button aria-label="Remove milestone" className="rounded-lg p-1.5 text-muted-soft hover:bg-black/5 hover:text-bad" onClick={() => patchMonth(mi, { milestones: m.milestones.filter((_, i) => i !== si) })}>
                          <Trash2 className="h-4 w-4" />
                        </button>
                      )}
                    </div>
                  ))}
                  {!locked && (
                    <Button
                      size="sm"
                      variant="ghost"
                      icon={<Plus className="h-3.5 w-3.5" />}
                      onClick={() => patchMonth(mi, { milestones: [...m.milestones, { id: uid('pm'), title: 'New milestone', due_date: m.end_date || new Date().toISOString().slice(0, 10), deliverable_id: null }] })}
                    >
                      Add milestone
                    </Button>
                  )}
                </div>
              </Card>
            </li>
          );
        })}
      </ol>
      {!locked && (
        <Button variant="secondary" icon={<Plus className="h-4 w-4" />} disabled={months.length >= 12} onClick={addMonth}>
          Add month
        </Button>
      )}

      <Card tone="sage" className="space-y-4 p-5">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wide text-muted-soft">Estimated cost</p>
            <p className="font-display text-3xl font-semibold text-forest">{formatINR(estimate.total)}</p>
            <p className="mt-1 text-xs text-muted">
              {estimate.hours} h × {formatINR(estimate.hourly_rate)}
              {estimate.contingency_pct > 0 ? ` + ${estimate.contingency_pct}% buffer for ${unresolved} unresolved item${unresolved === 1 ? '' : 's'}` : ''}
            </p>
          </div>
          <div className="text-right text-xs text-muted">
            <p>Proposal you won: <b className="text-ink">{formatINR(agreedPrice)}</b></p>
            <p>Over {months.length} month{months.length === 1 ? '' : 's'}</p>
          </div>
        </div>

        <Field label="Your price (₹)" hint="Starts at the estimate. Change it if you want to quote differently.">
          <input className="field" disabled={locked} inputMode="numeric" aria-label="Your price (₹)" value={finalCost} onChange={(e) => setFinalCost(e.target.value.replace(/[^\d]/g, ''))} />
        </Field>

        {planChanged && (
          <Field label="Why did you change the plan?" hint="Required: the client sees this next to your plan." error={errors.plan_note}>
            <textarea className="field min-h-[80px]" disabled={locked} value={planNote} onChange={(e) => setPlanNote(e.target.value)} placeholder="Explain your approach: what you moved, added or dropped, and why." />
          </Field>
        )}
        {priceChanged && (
          <Field label="Why is your price different from the estimate?" hint="Required: the client sees this next to your price." error={errors.cost_note}>
            <textarea className="field min-h-[80px]" disabled={locked} value={costNote} onChange={(e) => setCostNote(e.target.value)} placeholder="Explain the pricing: discount, extra effort, risk, tools…" />
          </Field>
        )}
        {errors.plan && <p role="alert" className="text-sm font-medium text-bad">{errors.plan}</p>}

        {!locked && (
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" loading={busy === 'save'} onClick={() => void run('save')}>Save draft</Button>
            <Button icon={<Send className="h-4 w-4" />} loading={busy === 'send'} onClick={() => void run('send')}>Send plan and price to client</Button>
          </div>
        )}
      </Card>
    </div>
  );
}
