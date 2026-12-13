import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import { Modal } from '../../components/ui/overlays';
import { Button, Field, StatusBadge, TagInput } from '../../components/ui/primitives';
import { useToast } from '../../components/ui/Toast';
import { api } from '../../lib/api';
import { SKILL_OPTIONS, countItems, suggestTicketDefaults } from '../../lib/analysis';
import { errorMessage } from '../../lib/utils';
import type { Brief, Ticket } from '../../types';

function defaultDeadline(): string {
  const d = new Date();
  d.setDate(d.getDate() + 45);
  return d.toISOString().slice(0, 10);
}

export function PublishTicketModal({
  open,
  onClose,
  brief,
  onDone,
}: {
  open: boolean;
  onClose: () => void;
  brief: Brief;
  onDone: (ticket: Ticket, published: boolean) => void;
}) {
  const toast = useToast();
  const defaults = useMemo(() => suggestTicketDefaults(brief), [brief]);
  const [skills, setSkills] = useState<string[]>(defaults.skills);
  const [min, setMin] = useState(String(defaults.budget_min));
  const [max, setMax] = useState(String(defaults.budget_max));
  const [deadline, setDeadline] = useState(defaultDeadline());
  const [busy, setBusy] = useState<'draft' | 'publish' | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [submitError, setSubmitError] = useState<string | null>(null);
  const counts = countItems(brief.items);

  useEffect(() => {
    if (!open) return;
    setSkills(defaults.skills);
    setMin(String(defaults.budget_min));
    setMax(String(defaults.budget_max));
    setDeadline(defaultDeadline());
    setErrors({});
    setSubmitError(null);
  }, [open, defaults]);

  const submit = async (publish: boolean) => {
    if (busy !== null) return;
    const next: Record<string, string> = {};
    const lo = Number(min);
    const hi = Number(max);
    if (skills.length === 0) next.skills = 'Add at least one skill so the right freelancers find this ticket.';
    if (!Number.isFinite(lo) || lo <= 0) next.min = 'Enter a minimum budget in ₹.';
    if (!Number.isFinite(hi) || hi < lo) next.max = 'Maximum must be at least the minimum.';
    if (deadline && new Date(deadline).getTime() < Date.now() - 86_400_000) next.deadline = 'Pick a date in the future.';
    setErrors(next);
    setSubmitError(null);
    if (Object.keys(next).length > 0) return;

    setBusy(publish ? 'publish' : 'draft');
    try {
      const ticket = await api.tickets.create({
        brief_id: brief.id,
        skills,
        budget_min: lo,
        budget_max: hi,
        deadline: deadline || null,
        publish,
      });
      toast.success(publish ? 'Ticket published. Freelancers can now see your verified brief.' : 'Saved as a draft ticket.');
      onDone(ticket, publish);
    } catch (e) {
      const msg = errorMessage(e, 'Could not create ticket.');
      setSubmitError(msg);
      toast.error(msg);
    } finally {
      setBusy(null);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Publish as Verified Ticket"
      subtitle="Freelancers see your brief, its readiness score and every open question before they bid."
      footer={
        <>
          <Button variant="secondary" loading={busy === 'draft'} disabled={busy !== null} onClick={() => void submit(false)}>
            Save as draft
          </Button>
          <Button loading={busy === 'publish'} disabled={busy !== null} onClick={() => void submit(true)}>
            Publish ticket
          </Button>
        </>
      }
    >
      <div className="space-y-5">
        {submitError && (
          <div role="alert" className="rounded-xl border border-bad/30 bg-bad-soft/60 px-3.5 py-2.5 text-xs text-bad">
            {submitError}
          </div>
        )}
        <div className="rounded-xl border border-line bg-white/70 p-4">
          <p className="text-sm font-semibold">{brief.title}</p>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <StatusBadge status="confirmed" count={counts.confirmed} />
            <StatusBadge status="unclear" count={counts.unclear} />
            <StatusBadge status="missing" count={counts.missing} />
            <span className="text-xs font-semibold text-muted">Readiness {brief.readiness_score}%</span>
          </div>
        </div>

        {brief.readiness_score < 60 && (
          <div className="flex gap-3 rounded-xl border border-[#F0DDB8] bg-[#FBF0DC] p-3.5 text-sm text-[#7A4A08]">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <p>
              This brief is only {brief.readiness_score}% ready, so bids may be far apart. Consider sending the clarification questions first. You can publish anyway.
            </p>
          </div>
        )}

        <Field label="Required skills" error={errors.skills}>
          <TagInput value={skills} onChange={setSkills} suggestions={SKILL_OPTIONS} />
        </Field>

        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Budget minimum (₹)" error={errors.min}>
            <input className="field" inputMode="numeric" value={min} onChange={(e) => setMin(e.target.value.replace(/[^\d]/g, ''))} />
          </Field>
          <Field label="Budget maximum (₹)" error={errors.max}>
            <input className="field" inputMode="numeric" value={max} onChange={(e) => setMax(e.target.value.replace(/[^\d]/g, ''))} />
          </Field>
        </div>

        <Field label="Deadline" hint="The date the client needs this live." error={errors.deadline}>
          <input type="date" className="field" value={deadline} onChange={(e) => setDeadline(e.target.value)} />
        </Field>
      </div>
    </Modal>
  );
}
