import { useEffect, useState } from 'react';
import { AlertTriangle, CalendarClock, CheckCircle2, IndianRupee, Sparkles, UserRound } from 'lucide-react';
import { Drawer } from '../../components/ui/overlays';
import { Button, Card, ErrorNotice, Field, LoadingBlock, Pill } from '../../components/ui/primitives';
import { useToast } from '../../components/ui/Toast';
import { VerifiedBrief } from '../../components/VerifiedBrief';
import { api } from '../../lib/api';
import { useAsync } from '../../lib/hooks';
import { errorMessage, formatDate, formatINR, timeAgo } from '../../lib/utils';
import type { ProposalDraft } from '../../types';
import { budgetText, ReadinessBar } from './TicketCard';

/** Freelancer-side ticket inspection: full verified brief + TBC factor + AI Proposal Copilot. */
export function TicketDetailDrawer({
  ticketId,
  onClose,
  onChanged,
  applicantsHint,
}: {
  ticketId: string | null;
  /** Applicant count already known by the caller (the single-ticket API hides it from non-owners). */
  applicantsHint?: number;
  onClose: () => void;
  onChanged: () => void;
}) {
  const toast = useToast();
  const { data: ticket, loading, error, reload, setData } = useAsync(
    () => (ticketId ? api.tickets.get(ticketId) : Promise.resolve(null)),
    [ticketId],
  );
  const [price, setPrice] = useState('');
  const [days, setDays] = useState('30');
  const [note, setNote] = useState('');
  const [assumptions, setAssumptions] = useState<string[]>([]);
  const [draft, setDraft] = useState<ProposalDraft | null>(null);
  const [drafting, setDrafting] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!ticket) return;
    setPrice(String(Math.round((ticket.budget_min + ticket.budget_max) / 2 / 500) * 500));
    setDays('30');
    setNote('');
    setAssumptions([]);
    setDraft(null);
    setErrors({});
  }, [ticket?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const runCopilot = async () => {
    if (!ticket) return;
    setDrafting(true);
    try {
      const res = await api.tickets.draftProposal(ticket.id);
      setDraft(res);
      if (res.suggested_price) setPrice(String(Math.round(res.suggested_price)));
      if (res.suggested_timeline_days) setDays(String(res.suggested_timeline_days));
      setNote(res.proposal_note);
      setAssumptions(res.assumptions);
      toast.success('AI Proposal Copilot drafted your quote using Confirmed scope only.');
    } catch (e) {
      toast.error(errorMessage(e, 'Could not generate AI proposal draft.'));
    } finally {
      setDrafting(false);
    }
  };

  const submit = async () => {
    if (!ticket) return;
    const next: Record<string, string> = {};
    const p = Number(price);
    const d = Number(days);
    if (!Number.isFinite(p) || p <= 0) next.price = 'Enter your price in ₹.';
    if (!Number.isInteger(d) || d < 1 || d > 365) next.days = 'Enter a whole number of days (1 to 365).';
    if (note.trim().length < 20) {
      next.note = 'Say a little about how you would approach this (at least 20 characters).';
    }
    setErrors(next);
    if (Object.keys(next).length > 0) return;
    setBusy(true);
    try {
      const proposal = await api.tickets.submitProposal(ticket.id, {
        price: p,
        timeline_days: d,
        note: note.trim(),
        assumptions,
      });
      setData({ ...ticket, my_proposal: proposal, proposals_count: applicants + 1 });
      toast.success('Proposal sent. The client will be notified.');
      onChanged();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const withdraw = async () => {
    if (busy || !ticket?.my_proposal) return;
    setBusy(true);
    try {
      await api.tickets.withdrawProposal(ticket.my_proposal.id);
      toast.success('Proposal withdrawn.');
      reload();
      onChanged();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const confirm = async () => {
    if (busy || !ticket?.my_proposal) return;
    setBusy(true);
    try {
      await api.tickets.confirmProposal(ticket.my_proposal.id);
      toast.success('Proposal confirmed. Your project server is ready.');
      reload();
      onChanged();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const decline = async () => {
    if (busy || !ticket?.my_proposal) return;
    setBusy(true);
    try {
      await api.tickets.declineProposal(ticket.my_proposal.id);
      toast.success('Proposal declined.');
      reload();
      onChanged();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const mine = ticket?.my_proposal ?? null;
  const applicants = Math.max(ticket?.proposals_count ?? 0, applicantsHint ?? 0);
  const tbcCount =
    ticket?.tbc_count ??
    ticket?.counts.tbc ??
    (ticket ? (ticket.counts.unclear ?? 0) + (ticket.counts.missing ?? 0) : 0);

  return (
    <Drawer
      open={Boolean(ticketId)}
      onClose={onClose}
      title={ticket?.title ?? 'Verified ticket'}
      subtitle={ticket ? `Posted by ${ticket.client_name} · ${timeAgo(ticket.created_at)}` : undefined}
      width="max-w-2xl"
    >
      {loading && !ticket && <LoadingBlock label="Opening ticket…" />}
      {error && <ErrorNotice message={error} onRetry={reload} />}
      {ticket && (
        <div className="space-y-6">
          <div className="grid gap-3 sm:grid-cols-3">
            <Card className="p-3.5">
              <p className="flex items-center gap-1.5 text-xs text-muted">
                <IndianRupee className="h-3.5 w-3.5" /> Budget
              </p>
              <p className="mt-1 text-sm font-bold">{budgetText(ticket)}</p>
            </Card>
            <Card className="p-3.5">
              <p className="flex items-center gap-1.5 text-xs text-muted">
                <CalendarClock className="h-3.5 w-3.5" /> Deadline
              </p>
              <p className="mt-1 text-sm font-bold">{formatDate(ticket.deadline)}</p>
            </Card>
            <Card className="p-3.5">
              <p className="flex items-center gap-1.5 text-xs text-muted">
                <UserRound className="h-3.5 w-3.5" /> Applicants
              </p>
              <p className="mt-1 text-sm font-bold">{applicants === 0 ? 'No one has applied yet' : `${applicants} freelancer${applicants === 1 ? '' : 's'} applied`}</p>
            </Card>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {ticket.skills.map((s) => (
              <Pill key={s} tone="sand">
                {s}
              </Pill>
            ))}
            <span className="ml-auto">
              <ReadinessBar score={ticket.readiness_score} />
            </span>
          </div>

          {/* Freelancer TBC Factor View */}
          <Card tone="sand" className="border-[#E6C78A] p-4">
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[#B86A0C]" />
              <div className="text-xs">
                <p className="font-bold text-ink">
                  TBC Factor ({tbcCount} unconfirmed {tbcCount === 1 ? 'item' : 'items'})
                </p>
                <p className="mt-1 text-muted">
                  {ticket.tbc_factor ||
                    (tbcCount > 0
                      ? 'Quote only the Confirmed requirements below and list TBC items as explicit assumptions so scope remains protected.'
                      : 'All requirements are Confirmed (0 TBC items).')}
                </p>
              </div>
            </div>
          </Card>

          {ticket.brief ? (
            <VerifiedBrief brief={ticket.brief} />
          ) : (
            <p className="text-sm text-muted">The full brief is not available for this ticket.</p>
          )}

          <section className="border-t border-line pt-6">
            {mine && mine.status !== 'withdrawn' ? (
              <Card tone="sage" className="p-5">
                <div className="flex items-center gap-2 font-sans text-base font-bold">
                  <CheckCircle2 className="h-5 w-5 text-ok" /> Your proposal
                  <Pill
                    tone={mine.status === 'accepted' ? 'green' : mine.status === 'rejected' ? 'coral' : 'amber'}
                    className="ml-auto"
                  >
                    {mine.status === 'pending'
                      ? 'Awaiting client'
                      : mine.status === 'accepted_pending_confirmation'
                        ? 'Awaiting your confirmation'
                        : mine.status === 'accepted'
                          ? 'Accepted'
                          : mine.status === 'expired'
                            ? 'Confirmation expired'
                            : 'Not selected'}
                  </Pill>
                </div>
                <p className="mt-2 text-sm">
                  {formatINR(mine.price)} · {mine.timeline_days} days
                </p>
                <p className="mt-1 whitespace-pre-line text-sm text-muted">{mine.note}</p>
                {mine.assumptions && mine.assumptions.length > 0 && (
                  <div className="mt-3 rounded-xl bg-white/70 p-3 text-xs">
                    <p className="font-semibold text-ink">Listed TBC Assumptions:</p>
                    <ul className="mt-1 list-disc space-y-0.5 pl-4 text-muted">
                      {mine.assumptions.map((a, i) => (
                        <li key={i}>{a}</li>
                      ))}
                    </ul>
                  </div>
                )}
                {mine.status === 'accepted_pending_confirmation' && (
                  <div className="mt-4 space-y-2">
                    {mine.confirmation_expires_at && (
                      <p className="text-xs text-muted">
                        Confirmation deadline: {new Date(mine.confirmation_expires_at).toLocaleString()}
                      </p>
                    )}
                    <div className="flex flex-wrap gap-2">
                      <Button size="sm" loading={busy} disabled={busy} onClick={() => void confirm()}>
                        Confirm & Start
                      </Button>
                      <Button size="sm" variant="ghost" className="text-bad" disabled={busy} onClick={() => void decline()}>
                        Decline
                      </Button>
                    </div>
                  </div>
                )}
                {(mine.status === 'pending' || (mine.status === 'accepted' && ticket.status === 'assigned')) && (
                  <div className="mt-4">
                    <Button size="sm" variant="ghost" className="text-bad" loading={busy} onClick={() => void withdraw()}>
                      Withdraw Proposal
                    </Button>
                  </div>
                )}
              </Card>
            ) : ticket.status !== 'open' ? (
              <p className="rounded-xl border border-line bg-white/60 px-4 py-3 text-sm text-muted">
                This ticket is no longer accepting proposals.
              </p>
            ) : (
              <div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="font-sans text-lg font-bold">Submit a proposal</h3>
                    <p className="mt-1 text-[13px] text-muted">
                      Price against Confirmed items only, and list TBC items as explicit assumptions.
                    </p>
                  </div>
                  <Button
                    size="sm"
                    variant="secondary"
                    icon={<Sparkles className="h-3.5 w-3.5" />}
                    loading={drafting}
                    onClick={() => void runCopilot()}
                  >
                    Draft with AI Copilot
                  </Button>
                </div>

                {drafting && (
                  <div className="mt-4 animate-pulse space-y-2 rounded-xl border border-line bg-sand p-4" aria-label="Drafting proposal with AI Copilot">
                    <div className="h-3 w-44 rounded bg-sand-deep" />
                    <div className="h-2.5 w-full rounded bg-white/80" />
                    <div className="h-2.5 w-3/4 rounded bg-white/80" />
                  </div>
                )}

                {draft && !drafting && (
                  <Card tone="sand" className="mt-4 space-y-2 p-3.5 text-xs">
                    <p className="font-bold text-ink">AI Copilot Analysis ({draft.tbc_factor})</p>
                    {draft.confirmed_scope_summary.length > 0 && (
                      <div>
                        <p className="font-semibold text-ok">Confirmed scope quoted:</p>
                        <ul className="mt-0.5 list-disc pl-4 text-muted">
                          {draft.confirmed_scope_summary.map((c, i) => (
                            <li key={i}>{c}</li>
                          ))}
                        </ul>
                      </div>
                    )}
                    {draft.assumptions.length > 0 && (
                      <div>
                        <p className="font-semibold text-[#B86A0C]">TBC assumptions excluded from base price:</p>
                        <ul className="mt-0.5 list-disc pl-4 text-muted">
                          {draft.assumptions.map((a, i) => (
                            <li key={i}>{a}</li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </Card>
                )}

                <div className="mt-4 grid gap-4 sm:grid-cols-2">
                  <Field label="Your price (₹)" hint={`Client budget ${budgetText(ticket)}`} error={errors.price}>
                    <input
                      className="field"
                      inputMode="numeric"
                      value={price}
                      onChange={(e) => setPrice(e.target.value.replace(/[^\d]/g, ''))}
                    />
                  </Field>
                  <Field label="Timeline (days)" error={errors.days}>
                    <input
                      className="field"
                      inputMode="numeric"
                      value={days}
                      onChange={(e) => setDays(e.target.value.replace(/[^\d]/g, ''))}
                    />
                  </Field>
                </div>
                <div className="mt-4">
                  <Field label="Note to the client" error={errors.note}>
                    <textarea
                      className="field min-h-[120px] resize-y"
                      value={note}
                      onChange={(e) => setNote(e.target.value)}
                      placeholder="How you would approach it, Confirmed deliverables covered, and what needs clarification before starting."
                    />
                  </Field>
                </div>
                <Button className="mt-4 w-full" size="lg" loading={busy} onClick={() => void submit()}>
                  Submit proposal
                </Button>
              </div>
            )}
          </section>
        </div>
      )}
    </Drawer>
  );
}
