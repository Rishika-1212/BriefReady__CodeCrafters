import { useState } from 'react';
import { Check, ClipboardPaste, Copy, MessageCircleQuestion, PartyPopper } from 'lucide-react';
import { Button, Card, Pill } from '../../components/ui/primitives';
import { useToast } from '../../components/ui/Toast';
import { questionsToMessage } from '../../lib/analysis';
import { cn, copyText } from '../../lib/utils';
import type { ClarificationQuestion } from '../../types';

const PRIORITY_TONE = { high: 'coral', medium: 'amber', low: 'neutral' } as const;
const PRIORITY_LABEL = { high: 'High', medium: 'Medium', low: 'Low' } as const;

export function QuestionsPanel({ title, questions, onPasteReply }: { title: string; questions: ClarificationQuestion[]; onPasteReply: () => void }) {
  const toast = useToast();
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const copyOne = async (q: ClarificationQuestion) => {
    const ok = await copyText(q.text);
    if (ok) {
      setCopiedId(q.id);
      setTimeout(() => setCopiedId((c) => (c === q.id ? null : c)), 1600);
    } else toast.error('Could not copy. Select the text and copy it manually.');
  };

  const copyAll = async () => {
    const ok = await copyText(questionsToMessage(title, questions));
    if (ok) toast.success('Copied as a ready-to-send message.');
    else toast.error('Could not copy to the clipboard.');
  };

  if (questions.length === 0) {
    return (
      <Card tone="sage" className="flex items-center gap-4 p-5">
        <PartyPopper className="h-8 w-8 text-forest" />
        <div>
          <h2 className="font-sans text-lg font-bold">No open questions</h2>
          <p className="text-sm text-muted">Everything in this brief is confirmed. It is ready to publish.</p>
        </div>
      </Card>
    );
  }

  return (
    <Card className="p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 font-sans text-lg font-bold">
            <MessageCircleQuestion className="h-5 w-5 text-muted" />
            Client Clarification Questions
          </h2>
          <p className="mt-1 text-[13px] text-muted">Ordered by how much each one affects price and scope. Ask the top ones first.</p>
        </div>
        <div className="flex gap-2">
          <Button variant="secondary" size="sm" icon={<Copy className="h-3.5 w-3.5" />} onClick={() => void copyAll()}>
            Copy all
          </Button>
          <Button size="sm" icon={<ClipboardPaste className="h-3.5 w-3.5" />} onClick={onPasteReply}>
            Paste Client Reply
          </Button>
        </div>
      </div>
      <ol className="mt-4 space-y-2">
        {questions.map((q, i) => (
          <li key={q.id} className="flex items-start gap-3 rounded-xl border border-line bg-white/80 px-3.5 py-3">
            <span className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-sage text-xs font-bold text-forest">{i + 1}</span>
            <div className="min-w-0 flex-1">
              <p className="text-sm leading-relaxed text-ink">{q.text}</p>
              <Pill tone={PRIORITY_TONE[q.priority]} className="mt-1.5">
                {PRIORITY_LABEL[q.priority]} priority · {q.status === 'missing' ? 'missing' : 'unclear'}
              </Pill>
            </div>
            <button
              onClick={() => void copyOne(q)}
              aria-label={`Copy question ${i + 1}`}
              className={cn('rounded-lg p-2 transition-colors', copiedId === q.id ? 'bg-forest-mist text-forest' : 'text-muted-soft hover:bg-black/5 hover:text-ink')}
            >
              {copiedId === q.id ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
            </button>
          </li>
        ))}
      </ol>
    </Card>
  );
}
