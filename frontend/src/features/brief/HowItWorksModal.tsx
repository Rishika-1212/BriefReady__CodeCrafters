import { useEffect, useState } from 'react';
import { ClipboardPaste, Pause, Play, ScanSearch, MessageSquareText, Ticket, ShieldCheck } from 'lucide-react';
import { Modal } from '../../components/ui/overlays';
import { Button } from '../../components/ui/primitives';
import { cn } from '../../lib/utils';

const STEP_SECONDS = 12;

const STEPS = [
  {
    icon: ClipboardPaste,
    title: 'Paste the client’s message',
    body: 'Drop in the WhatsApp text, email or call notes exactly as it arrived. BriefReady keeps the original locked and word-for-word.',
    specimen: '“need a modern shop site, something like Nike but cheaper, asap”',
  },
  {
    icon: ScanSearch,
    title: 'See what is clear, vague or absent',
    body: 'Every requirement is sorted into Confirmed, Unclear or Missing, each tied to the exact words that support it.',
    specimen: 'Confirmed: online store  ·  Unclear: “modern”, “asap”  ·  Missing: budget',
  },
  {
    icon: MessageSquareText,
    title: 'Ask the right questions, once',
    body: 'Get a prioritised list of clarification questions. Paste the client’s reply and the open items update themselves.',
    specimen: '1. What is the exact date you need this live?',
  },
  {
    icon: Ticket,
    title: 'Publish a verified ticket',
    body: 'Turn the brief into a job post with skills, budget and deadline. Freelancers see the readiness score before they bid.',
    specimen: 'Readiness 86%  ·  ₹60,000 – ₹80,000  ·  Live by 30 Nov',
  },
  {
    icon: ShieldCheck,
    title: 'Build with a scope guard',
    body: 'Accepted work moves into a project server. Milestones mirror the brief, and chat that drifts from it is flagged immediately.',
    specimen: 'Possible scope change: “Can you also add table reservations?”',
  },
];

export function HowItWorksModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [elapsed, setElapsed] = useState(0);
  const [playing, setPlaying] = useState(true);
  const total = STEP_SECONDS * STEPS.length;

  useEffect(() => {
    if (!open) {
      setElapsed(0);
      setPlaying(true);
      return;
    }
    if (!playing) return;
    const t = setInterval(() => setElapsed((e) => (e + 0.25 >= total ? 0 : e + 0.25)), 250);
    return () => clearInterval(t);
  }, [open, playing, total]);

  const step = Math.min(STEPS.length - 1, Math.floor(elapsed / STEP_SECONDS));
  const s = STEPS[step];
  const Icon = s.icon;

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="How BriefReady works"
      subtitle="A one-minute walkthrough, from messy message to guarded delivery."
      footer={
        <>
          <Button variant="secondary" icon={playing ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />} onClick={() => setPlaying((p) => !p)}>
            {playing ? 'Pause' : 'Play'}
          </Button>
          <Button onClick={onClose}>Start my first analysis</Button>
        </>
      }
    >
      <div className="overflow-hidden rounded-2xl border border-line bg-white/70">
        <div className="h-1 w-full bg-[#E6E3D6]">
          <div className="h-full bg-forest transition-[width] duration-300" style={{ width: `${(elapsed / total) * 100}%` }} />
        </div>
        <div key={step} className="animate-pop p-6">
          <span className="inline-flex h-12 w-12 items-center justify-center rounded-2xl bg-forest text-white">
            <Icon className="h-6 w-6" />
          </span>
          <h3 className="mt-4 font-display text-2xl font-semibold">{s.title}</h3>
          <p className="mt-2 max-w-lg text-[15px] leading-relaxed text-muted">{s.body}</p>
          <p className="mt-5 rounded-xl border border-dashed border-[#D8D5C7] bg-sand px-4 py-3 text-sm text-ink">{s.specimen}</p>
        </div>
      </div>
      <div className="mt-4 flex items-center justify-center gap-2" role="tablist" aria-label="Steps">
        {STEPS.map((st, i) => (
          <button
            key={st.title}
            role="tab"
            aria-selected={i === step}
            aria-label={`Step ${i + 1}: ${st.title}`}
            onClick={() => setElapsed(i * STEP_SECONDS)}
            className={cn('h-2 rounded-full transition-all', i === step ? 'w-8 bg-forest' : 'w-2 bg-[#CFCBBB] hover:bg-muted-soft')}
          />
        ))}
      </div>
    </Modal>
  );
}
