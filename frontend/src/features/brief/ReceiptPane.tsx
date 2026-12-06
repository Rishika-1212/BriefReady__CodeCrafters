import { useEffect, useRef } from 'react';
import { FileText, Lock } from 'lucide-react';
import { getStatusMeta, Pill } from '../../components/ui/primitives';
import { cn, formatWhen } from '../../lib/utils';
import type { Brief, BriefItem, ItemStatus } from '../../types';

interface Seg {
  text: string;
  covering: Array<{ id: string; status: ItemStatus }>;
}

function buildSegments(text: string, doc: number, items: BriefItem[]): Seg[] {
  const spans: Array<{ id: string; status: ItemStatus; start: number; end: number }> = [];
  items.forEach((i) => {
    if (i.span && i.span.doc === doc) {
      spans.push({ id: i.id, status: i.status, start: i.span.start, end: i.span.end });
      return;
    }
    if (!i.span && doc === 0) {
      const q = (i.quote ?? i.source_quote ?? '').trim();
      if (q) {
        const idx = text.indexOf(q);
        if (idx >= 0) spans.push({ id: i.id, status: i.status, start: idx, end: idx + q.length });
      }
    }
  });
  const points = new Set<number>([0, text.length]);
  spans.forEach((s) => {
    points.add(Math.max(0, Math.min(text.length, s.start)));
    points.add(Math.max(0, Math.min(text.length, s.end)));
  });
  const sorted = Array.from(points).sort((a, b) => a - b);
  const segs: Seg[] = [];
  for (let i = 0; i < sorted.length - 1; i++) {
    const a = sorted[i];
    const b = sorted[i + 1];
    if (a === b) continue;
    segs.push({ text: text.slice(a, b), covering: spans.filter((s) => s.start <= a && s.end >= b).map(({ id, status }) => ({ id, status })) });
  }
  return segs;
}

function HighlightedText({ text, doc, items, activeId }: { text: string; doc: number; items: BriefItem[]; activeId: string | null }) {
  const segs = buildSegments(text, doc, items);
  return (
    <p className="whitespace-pre-wrap break-words text-[15px] leading-[1.85] text-ink">
      {segs.map((s, i) => {
        if (s.covering.length === 0) return <span key={i}>{s.text}</span>;
        const active = activeId !== null && s.covering.some((c) => c.id === activeId);
        const status = (s.covering.find((c) => c.id === activeId) ?? s.covering.find((c) => c.status === 'unclear') ?? s.covering[0]).status;
        return (
          <span
            key={i}
            data-active={active ? 'true' : undefined}
            className={cn(
              'rounded-[3px] transition-all duration-300',
              active && 'animate-pulseRing bg-[#F7D77E]/85 shadow-[0_0_0_3px_rgba(247,215,126,.55)]',
            )}
            style={{
              textDecorationLine: 'underline',
              textDecorationStyle: status === 'unclear' ? 'dotted' : 'solid',
              textDecorationColor: getStatusMeta(status).underline,
              textDecorationThickness: '2px',
              textUnderlineOffset: '4px',
            }}
          >
            {s.text}
          </span>
        );
      })}
    </p>
  );
}

/** Left pane of the receipt view: the verbatim, locked client message(s) with the active item's source highlighted. */
export function ReceiptPane({ brief, activeId }: { brief: Brief; activeId: string | null }) {
  const scroller = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!activeId || !scroller.current) return;
    const c = scroller.current;
    const el = c.querySelector<HTMLElement>('[data-active="true"]');
    if (!el) return;
    const top = el.getBoundingClientRect().top - c.getBoundingClientRect().top + c.scrollTop - c.clientHeight / 2 + el.clientHeight / 2;
    c.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
  }, [activeId]);

  const docs = [
    { doc: 0, label: 'Original client message', text: brief.original_text, when: brief.created_at },
    ...brief.replies.map((r, i) => ({ doc: i + 1, label: `Client reply ${i + 1}`, text: r.text, when: r.created_at })),
  ];

  return (
    <div ref={scroller} className="scroll-thin relative max-h-[calc(100vh-7rem)] space-y-4 overflow-y-auto pr-1">
      {docs.map((d) => (
        <article key={d.doc} className="overflow-hidden rounded-2xl border border-[#E6E0CC] bg-[#FBF8EE] shadow-soft">
          <header className="flex items-center justify-between gap-3 border-b border-dashed border-[#DDD6BE] px-5 py-3">
            <div className="flex min-w-0 items-center gap-2 text-sm font-semibold">
              <FileText className="h-4 w-4 shrink-0 text-muted" />
              <span className="truncate">{d.label}</span>
            </div>
            <Pill tone="sand" title="This text is stored exactly as received and cannot be edited">
              <Lock className="h-3 w-3" /> Locked · verbatim
            </Pill>
          </header>
          <div className="px-5 py-4">
            <HighlightedText text={d.text} doc={d.doc} items={brief.items} activeId={activeId} />
          </div>
          <footer className="border-t border-dashed border-[#DDD6BE] px-5 py-2.5 text-xs text-muted-soft">
            Received {formatWhen(d.when)} · {d.text.length.toLocaleString('en-IN')} characters
          </footer>
        </article>
      ))}
      <p className="px-1 text-xs leading-relaxed text-muted-soft">
        Underlined words are backed by an item on the right. Solid green marks something confirmed, dotted amber something unclear. Select an item to jump to its source.
      </p>
    </div>
  );
}
