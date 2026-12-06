import type { FreelancerResult } from '../../types';

export function ScoreBreakdownBar({ f }: { f: FreelancerResult }) {
  const c = f.breakdown.contributions;
  const segments = [
    { key: 'rel', label: 'Semantic 50%', value: c.relevance, color: 'bg-forest' },
    { key: 'skills', label: 'Skills 25%', value: c.skills, color: 'bg-[#2E7D5B]' },
    { key: 'rep', label: 'Reputation 15%', value: c.reputation, color: 'bg-[#D99B26]' },
    { key: 'rec', label: 'Recency 10%', value: c.recency, color: 'bg-sky' },
  ];

  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between text-xs">
        <span className="font-semibold text-muted">Match score</span>
        <span className="font-bold text-ink">{Math.round(f.score * 100)}%</span>
      </div>
      <div className="flex h-2 overflow-hidden rounded-full bg-paper-2">
        {segments.map((s) => (
          <div
            key={s.key}
            title={`${s.label}: ${Math.round(s.value * 100)}%`}
            className={s.color}
            style={{ width: `${Math.max(0, Math.min(100, s.value * 100))}%` }}
          />
        ))}
      </div>
      <div className="flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-muted-soft">
        <span>Semantic {Math.round(f.breakdown.relevance * 100)}%</span>
        <span>Completion {Math.round(f.breakdown.completion_rate * 100)}%</span>
        <span>Active {f.breakdown.active_days_ago === 0 ? 'today' : `${f.breakdown.active_days_ago}d ago`}</span>
      </div>
    </div>
  );
}
