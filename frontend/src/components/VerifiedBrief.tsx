import { Lock } from 'lucide-react';
import type { Brief, ItemStatus } from '../types';
import { countItems } from '../lib/analysis';
import { cn } from '../lib/utils';
import { STATUS_META, StatusBadge, StatusIcon, normalizeItemStatus } from './ui/primitives';

const ORDER: ItemStatus[] = ['confirmed', 'unclear', 'missing'];

/** Read-only rendering of a verified brief: used for ticket inspection and the pinned #requirements post. */
export function VerifiedBrief({ brief, showOriginal = true }: { brief: Brief; showOriginal?: boolean }) {
  const counts = countItems(brief.items);
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-2">
        <StatusBadge status="confirmed" count={counts.confirmed} />
        <StatusBadge status="unclear" count={counts.unclear} />
        <StatusBadge status="missing" count={counts.missing} />
        <span className="ml-auto text-xs font-semibold text-muted">Readiness {brief.readiness_score}%</span>
      </div>

      {ORDER.map((status) => {
        const rows = brief.items.filter((i) => normalizeItemStatus(i.status, i.ui_status) === status);
        if (rows.length === 0) return null;
        const m = STATUS_META[status];
        return (
          <section key={status}>
            <h4 className={cn('mb-2 text-sm font-bold', m.text)}>
              {m.label} ({rows.length})
            </h4>
            <ul className="space-y-2">
              {rows.map((i) => (
                <li key={i.id} className={cn('flex gap-3 rounded-xl border px-3.5 py-3', m.tint, m.border)}>
                  <StatusIcon status={status} size="sm" />
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-ink">{i.title}</p>
                    <p className="mt-0.5 text-[13px] leading-relaxed text-muted">{i.detail}</p>
                    {i.quote && <p className="mt-1.5 text-xs italic text-muted-soft">“{i.quote}”</p>}
                  </div>
                </li>
              ))}
            </ul>
          </section>
        );
      })}

      <section>
        <h4 className="mb-2 text-sm font-bold text-ink">Deliverables ({brief.deliverables.length})</h4>
        <ul className="space-y-1.5">
          {brief.deliverables.map((d) => (
            <li key={d.id} className="flex items-center gap-2 rounded-lg border border-line bg-white/70 px-3 py-2 text-sm">
              <span className="h-1.5 w-1.5 rounded-full bg-forest" />
              <span className="flex-1">{d.title}</span>
              {d.is_change_request && <span className="rounded-full bg-[#FBF0DC] px-2 py-0.5 text-[10px] font-semibold text-[#9A5A08]">Change request</span>}
            </li>
          ))}
        </ul>
      </section>

      {showOriginal && (
        <details className="rounded-xl border border-line bg-white/60 px-4 py-3">
          <summary className="flex cursor-pointer items-center gap-2 text-sm font-semibold text-ink">
            <Lock className="h-3.5 w-3.5 text-muted" />
            Original client message (verbatim)
          </summary>
          <p className="mt-3 whitespace-pre-wrap text-sm leading-relaxed text-muted">{brief.original_text}</p>
        </details>
      )}
    </div>
  );
}
