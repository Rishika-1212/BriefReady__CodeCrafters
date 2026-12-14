import { MapPin, Send, Sparkles, Star } from 'lucide-react';
import { Avatar, Button, Card, Pill } from '../../components/ui/primitives';
import { formatINR } from '../../lib/utils';
import type { Availability, FreelancerResult } from '../../types';
import { ScoreBreakdownBar } from './ScoreBreakdownBar';

const AVAIL: Record<Availability, { label: string; tone: 'green' | 'amber' | 'neutral' }> = {
  available: { label: 'Available now', tone: 'green' },
  part_time: { label: 'Part-time', tone: 'amber' },
  busy: { label: 'Busy', tone: 'neutral' },
};

export function FreelancerCard({
  f,
  onInvite,
  inviting,
  invited,
  onView,
  fit,
}: {
  f: FreelancerResult;
  onInvite?: () => void;
  inviting?: boolean;
  invited?: boolean;
  onView?: () => void;
  /** How well this freelancer fits the selected project. */
  fit?: { level: 'best' | 'good'; label: string } | null;
}) {
  const av = AVAIL[f.availability] ?? AVAIL.available;
  return (
    <Card className="flex flex-col justify-between gap-4 p-5">
      <div className="space-y-3">
        <div className="flex items-start justify-between gap-3">
          <div className="flex min-w-0 items-center gap-3">
            <button type="button" onClick={onView} disabled={!onView} aria-label={`View ${f.name}'s profile`} className="shrink-0 rounded-full"><Avatar name={f.name} size={44} /></button>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5">
                <h3 className="truncate font-sans text-base font-bold text-ink">{onView ? <button type="button" onClick={onView} className="truncate text-left hover:text-forest hover:underline">{f.name}</button> : f.name}</h3>
                {f.is_new_talent && (
                  <Pill tone="amber" className="gap-1">
                    <Sparkles className="h-3 w-3" /> New talent
                  </Pill>
                )}
                {fit && <Pill tone={fit.level === 'best' ? 'green' : 'amber'} className="gap-1"><Sparkles className="h-3 w-3" /> {fit.label}</Pill>}
                {f.is_demo && <Pill tone="neutral">Demo data</Pill>}
              </div>
              <p className="truncate text-xs text-muted">{f.headline}</p>
            </div>
          </div>
          <div className="shrink-0 text-right">
            <p className="text-sm font-bold text-ink">Min {formatINR(f.min_project_budget)}</p>
            <p className="text-[11px] text-muted-soft">project floor</p>
          </div>
        </div>

        <p className="text-xs leading-relaxed text-muted">{f.bio}</p>

        <div className="flex flex-wrap gap-1.5">
          {f.skills.slice(0, 6).map((s) => (
            <Pill key={s} tone="neutral">
              {s}
            </Pill>
          ))}
        </div>

        {f.match_reasons && f.match_reasons.length > 0 && (
          <p className="text-xs font-medium text-forest">{f.match_reasons.join(' · ')}</p>
        )}

        <ScoreBreakdownBar f={f} />
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-3 text-xs">
        <div className="flex flex-wrap items-center gap-3 text-muted">
          <span className="inline-flex items-center gap-1 font-semibold text-ink">
            <Star className="h-3.5 w-3.5 fill-[#D99B26] text-[#D99B26]" />
            {f.reviews_count > 0 ? `${f.rating.toFixed(1)} (${f.reviews_count})` : 'New'}
          </span>
          <span className="inline-flex items-center gap-1">
            <MapPin className="h-3.5 w-3.5" /> {f.location || 'Remote'}
          </span>
          <Pill tone={av.tone}>{av.label}</Pill>
        </div>
        {onInvite && (
          <Button
            size="sm"
            variant={invited ? 'secondary' : 'primary'}
            disabled={invited}
            loading={inviting}
            icon={<Send className="h-3.5 w-3.5" />}
            onClick={onInvite}
          >
            {invited ? 'Invited' : 'Invite to bid'}
          </Button>
        )}
      </div>
    </Card>
  );
}
