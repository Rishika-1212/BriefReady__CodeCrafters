import { useState } from 'react';
import { ClipboardPaste } from 'lucide-react';
import { Drawer } from '../../components/ui/overlays';
import { Button, StatusIcon } from '../../components/ui/primitives';
import { useToast } from '../../components/ui/Toast';
import { api } from '../../lib/api';
import { errorMessage } from '../../lib/utils';
import type { Brief } from '../../types';

export function ReplyDrawer({ open, onClose, brief, onApplied }: { open: boolean; onClose: () => void; brief: Brief; onApplied: (updated: Brief) => void }) {
  const toast = useToast();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const tbc = brief.items.filter((i) => i.status !== 'confirmed');

  const submit = async () => {
    const trimmed = text.trim();
    if (trimmed.length < 5) {
      setError('Paste the client’s reply first.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const updated = await api.briefs.reply(brief.id, trimmed);
      const before = new Map(brief.items.map((i) => [i.key, i.status]));
      const resolved = updated.items.filter((i) => i.status === 'confirmed' && before.get(i.key) !== undefined && before.get(i.key) !== 'confirmed').length;
      const added = updated.items.filter((i) => !before.has(i.key)).length;
      onApplied(updated);
      setText('');
      onClose();
      if (resolved + added === 0) toast.info('Reply saved, but it did not settle any open item. Try asking the questions again.');
      else toast.success(`${resolved} open item${resolved === 1 ? '' : 's'} confirmed${added ? `, ${added} new found` : ''}. Readiness is now ${updated.readiness_score}%.`);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Drawer
      open={open}
      onClose={onClose}
      title="Paste Client Reply"
      subtitle="Paste the answer exactly as it arrived. Open items it settles will move to Confirmed."
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button icon={<ClipboardPaste className="h-4 w-4" />} loading={busy} onClick={() => void submit()}>
            Update TBC items
          </Button>
        </>
      }
    >
      <label className="label" htmlFor="reply-text">
        Client’s reply
      </label>
      <textarea
        id="reply-text"
        className="field min-h-[200px] resize-y leading-relaxed"
        placeholder="e.g. Budget is ₹80,000 and we need it live by 20 Oct. Hosting on Vercel with Supabase auth. Android and iOS app is phase 2."
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          setError(null);
        }}
        disabled={busy}
      />
      {error && <p className="mt-2 text-sm font-medium text-bad">{error}</p>}

      <h3 className="mb-2 mt-6 text-sm font-bold">Still to be confirmed ({tbc.length})</h3>
      {tbc.length === 0 ? (
        <p className="text-sm text-muted">Nothing is waiting on the client right now.</p>
      ) : (
        <ul className="space-y-1.5">
          {tbc.map((i) => (
            <li key={i.id} className="flex items-center gap-2.5 rounded-lg border border-line bg-white/70 px-3 py-2 text-sm">
              <StatusIcon status={i.status} size="sm" />
              <span className="truncate">{i.title}</span>
            </li>
          ))}
        </ul>
      )}
    </Drawer>
  );
}
