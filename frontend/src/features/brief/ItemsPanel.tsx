import { useMemo, useState } from 'react';
import { MessageSquareQuote } from 'lucide-react';
import { getStatusMeta, Pill, Segmented, StatusIcon } from '../../components/ui/primitives';
import { cn } from '../../lib/utils';
import type { BriefItem, ItemCounts, ItemStatus } from '../../types';

type Filter = 'all' | ItemStatus;

export function ItemsPanel({
  items,
  counts,
  activeId,
  onSelect,
}: {
  items: BriefItem[];
  counts: ItemCounts;
  activeId: string | null;
  onSelect: (id: string | null) => void;
}) {
  const [filter, setFilter] = useState<Filter>('all');
  const rows = useMemo(() => {
    const order: Record<ItemStatus, number> = { confirmed: 0, unclear: 1, missing: 2 };
    return items.filter((i) => filter === 'all' || i.status === filter).sort((a, b) => order[a.status] - order[b.status]);
  }, [items, filter]);

  return (
    <section aria-labelledby="items-h">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <h2 id="items-h" className="font-sans text-lg font-bold">What the client said</h2>
        <Segmented
          size="sm"
          value={filter}
          onChange={setFilter}
          label="Filter items"
          options={[
            { value: 'all', label: 'All', count: items.length },
            { value: 'confirmed', label: 'Confirmed', count: counts.confirmed },
            { value: 'unclear', label: 'Unclear', count: counts.unclear },
            { value: 'missing', label: 'Missing', count: counts.missing },
          ]}
        />
      </div>
      <ul className="space-y-2.5">
        {rows.map((i) => {
          const m = getStatusMeta(i.status, i.ui_status);
          const active = activeId === i.id;
          const clickable = Boolean(i.span || i.quote || i.source_quote);
          return (
            <li key={i.id}>
              <button
                onClick={() => onSelect(active ? null : i.id)}
                aria-pressed={active}
                className={cn(
                  'w-full rounded-2xl border p-4 text-left transition-all',
                  m.tint,
                  m.border,
                  active ? 'ring-2 ring-forest/60 shadow-soft' : 'hover:shadow-soft',
                )}
              >
                <div className="flex items-start gap-3">
                  <StatusIcon status={i.status} />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <span className="text-sm font-semibold text-ink">{i.title}</span>
                      <Pill className="!bg-white/70">{i.category}</Pill>
                      {i.from_reply && <Pill tone="green">From client reply</Pill>}
                      {i.status !== 'confirmed' && (
                        <Pill tone={i.priority === 'high' ? 'coral' : i.priority === 'medium' ? 'amber' : 'neutral'}>
                          {i.priority === 'high' ? 'High priority' : i.priority === 'medium' ? 'Medium' : 'Low'}
                        </Pill>
                      )}
                    </div>
                    <p className="mt-1 text-[13px] leading-relaxed text-muted">{i.detail}</p>
                    {i.quote ? (
                      <p className="mt-2 flex items-start gap-1.5 text-xs italic text-muted-soft">
                        <MessageSquareQuote className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                        <span>“{i.quote}”</span>
                      </p>
                    ) : (
                      <p className="mt-2 text-xs text-muted-soft">{clickable ? '' : 'Not mentioned anywhere in the client’s message.'}</p>
                    )}
                  </div>
                </div>
              </button>
            </li>
          );
        })}
        {rows.length === 0 && <li className="rounded-xl border border-dashed border-line px-4 py-8 text-center text-sm text-muted">Nothing in this group.</li>}
      </ul>
    </section>
  );
}
