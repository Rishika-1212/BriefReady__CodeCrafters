import { useState } from 'react';
import { ListChecks, Plus, Trash2 } from 'lucide-react';
import { Card, Pill } from '../../components/ui/primitives';
import { cn, uid } from '../../lib/utils';
import type { Deliverable } from '../../types';

export function DeliverablesPanel({ deliverables, onChange, locked }: { deliverables: Deliverable[]; onChange: (next: Deliverable[]) => void; locked?: boolean }) {
  const [draft, setDraft] = useState('');

  const add = () => {
    const title = draft.trim();
    if (!title) return;
    const qa = deliverables.findIndex((d) => d.source_item_id === 'qa-handover');
    const item: Deliverable = { id: uid('dl'), title, done: false, source_item_id: null, is_change_request: false };
    const next = [...deliverables];
    next.splice(qa >= 0 ? qa : next.length, 0, item);
    onChange(next);
    setDraft('');
  };

  const patch = (id: string, p: Partial<Deliverable>) => onChange(deliverables.map((d) => (d.id === id ? { ...d, ...p } : d)));

  return (
    <Card className="p-5">
      <h2 className="flex items-center gap-2 font-sans text-lg font-bold">
        <ListChecks className="h-5 w-5 text-muted" />
        Deliverables
        <span className="text-sm font-medium text-muted-soft">
          {deliverables.filter((d) => d.done).length}/{deliverables.length}
        </span>
      </h2>
      <p className="mt-1 text-[13px] text-muted">When a proposal is accepted, each deliverable becomes a tracked milestone (up to 2 revision rounds, 7-day auto-accept). Edit the list until it matches what you will actually build.</p>
      <ul className="mt-4 space-y-2">
        {deliverables.map((d) => (
          <li key={d.id} className="group flex items-center gap-3 rounded-xl border border-line bg-white/80 px-3 py-2">
            <input
              type="checkbox"
              checked={d.done}
              onChange={(e) => patch(d.id, { done: e.target.checked })}
              aria-label={`Mark ${d.title} done`}
              className="h-4 w-4 shrink-0 rounded border-line accent-[#234634]"
            />
            <input
              value={d.title}
              disabled={locked}
              onChange={(e) => patch(d.id, { title: e.target.value })}
              aria-label="Deliverable name"
              className={cn('min-w-0 flex-1 bg-transparent py-1 text-sm outline-none focus:underline', d.done && 'text-muted-soft line-through')}
            />
            {d.is_change_request && <Pill tone="amber">Change request</Pill>}
            {!locked && (
              <button
                onClick={() => onChange(deliverables.filter((x) => x.id !== d.id))}
                aria-label={`Remove ${d.title}`}
                className="rounded-lg p-1.5 text-muted-soft opacity-60 hover:bg-blush hover:text-bad group-hover:opacity-100"
              >
                <Trash2 className="h-4 w-4" />
              </button>
            )}
          </li>
        ))}
      </ul>
      {!locked && (
        <div className="mt-3 flex gap-2">
          <input
            className="field"
            placeholder="Add a deliverable, e.g. Product import from CSV"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') add();
            }}
          />
          <button onClick={add} aria-label="Add deliverable" className="flex h-[42px] w-[42px] shrink-0 items-center justify-center rounded-xl bg-forest text-white hover:bg-forest-dark">
            <Plus className="h-4 w-4" />
          </button>
        </div>
      )}
    </Card>
  );
}
