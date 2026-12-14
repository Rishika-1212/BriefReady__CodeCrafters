import { useEffect, useRef, useState } from 'react';
import { ShieldAlert } from 'lucide-react';
import { api, errorMessage } from '../../lib/api';
import { formatDate } from '../../lib/utils';
import { Modal } from '../../components/ui/overlays';
import { Button, Field } from '../../components/ui/primitives';
import { useToast } from '../../components/ui/Toast';
import type { Dispute } from '../../types';

export interface WarningTemplate { key: string; label: string; title: string; message: string }

/** Neutral, editable starting points. A warning is a notice, not a finding of fault; no reporter details are included. */
export const WARNING_TEMPLATES: WarningTemplate[] = [
  {
    key: 'payment',
    label: 'Unauthorized additional payment demand',
    title: 'Notice regarding payment requests',
    message:
      'We have received a report regarding requests for additional payments beyond the agreed proposal. Please ensure that all payment requests follow the accepted agreement and BriefReady platform policies.',
  },
  {
    key: 'conduct',
    label: 'Unprofessional behaviour',
    title: 'Notice regarding professional conduct',
    message:
      'We have received a report concerning your conduct on BriefReady. Please maintain professional communication and follow our platform guidelines.',
  },
  {
    key: 'fraud',
    label: 'Fraud / suspicious activity',
    title: 'Notice regarding account activity',
    message:
      'Your account has been flagged for review following a report of potentially suspicious activity. Please ensure that your activities comply with BriefReady policies.',
  },
  {
    key: 'general',
    label: 'General policy reminder',
    title: 'Notice from the BriefReady admin team',
    message:
      'We have received a report involving your account. This is an administrative notice, not a finding of fault. Please review the BriefReady platform guidelines and keep your activity in line with them.',
  },
];

/** Pick a starting template from the report text; the admin can change it. */
export function suggestTemplate(reason: string): WarningTemplate {
  const t = reason.toLowerCase();
  const key = /(payment|paid|pay |extra money|additional|charge|price)/.test(t)
    ? 'payment'
    : /(fraud|scam|fake|suspicious|steal|stole|phishing)/.test(t)
      ? 'fraud'
      : /(rude|abus|harass|unprofessional|insult|threat|behaviou?r|toxic)/.test(t)
        ? 'conduct'
        : 'general';
  return WARNING_TEMPLATES.find((w) => w.key === key) ?? WARNING_TEMPLATES[0];
}

const roleText = (r?: string | null) => (r ? r.charAt(0).toUpperCase() + r.slice(1) : '');
const TEXTAREA = 'w-full rounded-xl border border-line-strong bg-surface p-3 text-sm focus:border-forest focus:outline-none';

/** Whether a queue row has someone an admin can warn (never the reporter, never the admin team). */
export function canIssueWarning(d: Dispute): boolean {
  return d.reported_target !== 'admin' && Boolean(d.reported_user_id) && d.reported_role !== 'admin';
}

export function IssueWarningModal({ dispute, onClose, onSent }: { dispute: Dispute | null; onClose: () => void; onSent?: () => void }) {
  const toast = useToast();
  const [templateKey, setTemplateKey] = useState('general');
  const [title, setTitle] = useState('');
  const [message, setMessage] = useState('');
  const [note, setNote] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // One key per opened modal: a double click or retry can never create a second warning.
  const idemKey = useRef('');

  useEffect(() => {
    if (!dispute) return;
    const tpl = suggestTemplate(dispute.reason);
    setTemplateKey(tpl.key);
    setTitle(tpl.title);
    setMessage(tpl.message);
    setNote('');
    setConfirming(false);
    setError(null);
    idemKey.current = `warn-${dispute.id}-${crypto.randomUUID()}`;
  }, [dispute]);

  if (!dispute?.reported_user_id) return null;
  const recipientId = dispute.reported_user_id;
  const isGeneral = dispute.kind === 'general';
  const titleOk = title.trim().length >= 3 && title.trim().length <= 120;
  const messageOk = message.trim().length >= 20 && message.trim().length <= 2000;

  const pickTemplate = (key: string) => {
    const tpl = WARNING_TEMPLATES.find((w) => w.key === key);
    if (!tpl) return;
    setTemplateKey(key);
    setTitle(tpl.title);
    setMessage(tpl.message);
  };

  const send = async () => {
    setSending(true);
    setError(null);
    try {
      await api.admin.issueWarning(
        {
          ...(isGeneral ? { report_id: dispute.id } : { dispute_id: dispute.id }),
          user_id: recipientId,
          title: title.trim(),
          message: message.trim(),
          ...(note.trim() ? { admin_note: note.trim() } : {}),
        },
        idemKey.current,
      );
      toast.success(`Warning sent to ${dispute.reported_name ?? 'the user'}.`);
      onSent?.();
      onClose();
    } catch (e) {
      setError(errorMessage(e, 'Could not send the warning.'));
      setConfirming(false);
    } finally {
      setSending(false);
    }
  };

  return (
    <Modal
      open
      onClose={sending ? () => undefined : onClose}
      title="Issue Warning"
      subtitle={`To ${dispute.reported_name ?? 'the reported user'}${dispute.reported_role ? ` (${roleText(dispute.reported_role)})` : ''}`}
      footer={
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="ghost" onClick={onClose} disabled={sending}>Cancel</Button>
          {confirming ? (
            <>
              <Button variant="secondary" onClick={() => setConfirming(false)} disabled={sending}>Back</Button>
              <Button loading={sending} onClick={() => void send()}>Confirm and send</Button>
            </>
          ) : (
            <Button disabled={!titleOk || !messageOk} onClick={() => setConfirming(true)}>Send Warning</Button>
          )}
        </div>
      }
    >
      <div className="space-y-3 text-sm">
        <dl className="grid gap-x-4 gap-y-1 rounded-xl bg-sand p-3 text-xs text-muted sm:grid-cols-2">
          <div><dt className="inline font-semibold">{isGeneral ? 'Report ID' : 'Dispute ID'}: </dt><dd className="inline font-mono">{dispute.id.slice(0, 8)}</dd></div>
          <div><dt className="inline font-semibold">Submitted: </dt><dd className="inline">{formatDate(dispute.created_at)}</dd></div>
          <div><dt className="inline font-semibold">Recipient (reported user): </dt><dd className="inline text-ink">{dispute.reported_name} ({roleText(dispute.reported_role)})</dd></div>
          <div><dt className="inline font-semibold">Project: </dt><dd className="inline">{dispute.ticket_id ? dispute.ticket_title ?? dispute.ticket_id.slice(0, 8) : 'None'}</dd></div>
        </dl>

        {confirming ? (
          <div className="space-y-3" aria-live="polite">
            <div className="flex items-start gap-2 rounded-xl border border-warn/50 bg-butter/40 p-3 text-ink">
              <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-warn" />
              <p>
                This warning will be delivered to <strong>{dispute.reported_name}</strong>’s account ({roleText(dispute.reported_role)}) and kept as a permanent record.
                It will not suspend the account or change any project or dispute.
              </p>
            </div>
            <div className="rounded-xl border border-line p-3">
              <p className="font-semibold text-ink">{title.trim()}</p>
              <p className="mt-1 whitespace-pre-line text-muted">{message.trim()}</p>
            </div>
          </div>
        ) : (
          <>
            <Field label="Start from a template">
              <select aria-label="Warning template" className="h-10 w-full rounded-xl border border-line-strong bg-surface px-3 text-sm focus:border-forest focus:outline-none" value={templateKey} onChange={(e) => pickTemplate(e.target.value)}>
                {WARNING_TEMPLATES.map((w) => <option key={w.key} value={w.key}>{w.label}</option>)}
              </select>
            </Field>
            <Field label="Warning title" error={title && !titleOk ? 'Use 3 to 120 characters.' : null}>
              <input aria-label="Warning title" className="h-10 w-full rounded-xl border border-line-strong bg-surface px-3 text-sm focus:border-forest focus:outline-none" value={title} maxLength={120} onChange={(e) => setTitle(e.target.value)} />
            </Field>
            <Field label="Warning message (visible to the user)" hint={`${message.trim().length}/2000 · use neutral wording; do not name the reporter or quote private evidence.`} error={message && !messageOk ? 'Use 20 to 2000 characters.' : null}>
              <textarea aria-label="Warning message" rows={5} className={TEXTAREA} value={message} maxLength={2000} onChange={(e) => setMessage(e.target.value)} />
            </Field>
            <Field label="Internal admin note (optional, never shown to the user)">
              <textarea aria-label="Internal admin note" rows={2} className={TEXTAREA} value={note} maxLength={2000} onChange={(e) => setNote(e.target.value)} />
            </Field>
          </>
        )}
        {error && <p role="alert" className="text-xs font-medium text-bad">{error}</p>}
      </div>
    </Modal>
  );
}
