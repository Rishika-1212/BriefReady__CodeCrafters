import { AlertCircle, CalendarClock, IndianRupee, Send } from 'lucide-react';
import { Card, Pill, StatusBadge } from '../../components/ui/primitives';
import { cn, formatDate, formatINR, timeAgo } from '../../lib/utils';
import type { Ticket, TicketStatus } from '../../types';

export const TICKET_STATUS: Record<TicketStatus, { label: string; tone: 'neutral' | 'green' | 'amber' | 'sand' }> = {
  draft: { label: 'Draft', tone: 'neutral' },
  open: { label: 'Open', tone: 'green' },
  assigned: { label: 'Assigned', tone: 'amber' },
  in_progress: { label: 'In progress', tone: 'amber' },
  delivered: { label: 'Delivered', tone: 'amber' },
  completed: { label: 'Completed', tone: 'sand' },
  closed: { label: 'Closed', tone: 'sand' },
  cancelled: { label: 'Cancelled', tone: 'neutral' },
  disputed: { label: 'Disputed', tone: 'amber' },
};

export function budgetText(t: Pick<Ticket, 'budget_min' | 'budget_max'>): string {
  return `${formatINR(t.budget_min)} – ${formatINR(t.budget_max)}`;
}

export function ReadinessBar({ score }: { score: number }) {
  const tone = score < 40 ? 'bg-bad' : score < 70 ? 'bg-warn' : 'bg-ok';
  return (
    <div className="flex items-center gap-2" title={`Clarification readiness ${score}%`}>
      <div className="h-1.5 w-24 overflow-hidden rounded-full bg-[#E6E3D6]">
        <div className={cn('h-full rounded-full', tone)} style={{ width: `${score}%` }} />
      </div>
      <span className="text-xs font-semibold text-muted">{score}% ready</span>
    </div>
  );
}

/** Card on the freelancer job board. */
export function TicketCard({ ticket, onOpen }: { ticket: Ticket; onOpen: () => void }) {
  const tbcCount = ticket.tbc_count ?? ticket.counts.tbc ?? (ticket.counts.unclear ?? 0) + (ticket.counts.missing ?? 0);
  return (
    <button onClick={onOpen} className="group block w-full text-left">
      <Card className="flex h-full flex-col p-5 transition-colors group-hover:border-forest/40">
        <div className="flex items-start justify-between gap-3">
          <h3 className="font-sans text-base font-bold leading-snug">{ticket.title}</h3>
          <ReadinessBar score={ticket.readiness_score} />
        </div>
        <p className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-muted-soft">
          <span>{ticket.client_name} · {timeAgo(ticket.created_at)}</span>
          {ticket.is_demo && <Pill tone="neutral">Demo data</Pill>}
        </p>
        <p className="mt-3 line-clamp-3 flex-1 text-[13px] leading-relaxed text-muted">{ticket.summary}</p>
        <div className="mt-4 flex flex-wrap gap-1.5">
          <StatusBadge status="confirmed" count={ticket.counts.confirmed} />
          <StatusBadge status="unclear" count={tbcCount} />
          {tbcCount > 0 && (
            <Pill tone="amber" className="gap-1">
              <AlertCircle className="h-3 w-3" /> {tbcCount} TBC factor
            </Pill>
          )}
        </div>
        <div className="mt-3 flex flex-wrap gap-1.5">
          {ticket.skills.slice(0, 5).map((s) => (
            <Pill key={s} tone="sand">
              {s}
            </Pill>
          ))}
        </div>
        <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-1.5 border-t border-line pt-3 text-xs text-muted">
          <span className="inline-flex items-center gap-1 font-semibold text-ink">
            <IndianRupee className="h-3.5 w-3.5" />
            {budgetText(ticket).replace(/₹/g, '')}
          </span>
          <span className="inline-flex items-center gap-1">
            <CalendarClock className="h-3.5 w-3.5" />
            {formatDate(ticket.deadline)}
          </span>
          <span className="inline-flex items-center gap-1">
            <Send className="h-3.5 w-3.5" />
            {(ticket.proposals_count ?? ticket.proposal_count ?? 0) === 0
              ? 'Be the first to apply'
              : `${ticket.proposals_count ?? ticket.proposal_count} freelancer${(ticket.proposals_count ?? ticket.proposal_count) === 1 ? '' : 's'} applied`}
          </span>
          {ticket.my_proposal && (
            <Pill tone="green" className="ml-auto">
              You bid
            </Pill>
          )}
        </div>
      </Card>
    </button>
  );
}
