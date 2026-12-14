import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Trash2 } from 'lucide-react';
import { api, errorMessage } from '../../lib/api';
import { Modal } from '../../components/ui/overlays';
import { Button } from '../../components/ui/primitives';
import { useToast } from '../../components/ui/Toast';

/** Admin-only "Delete account" button with a confirmation dialog. On success it returns to the list page. */
export function DeleteUserControl({ userId, name, role, backTo }: { userId: string; name: string; role: 'client' | 'freelancer'; backTo: string }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const toast = useToast();
  const navigate = useNavigate();

  const close = () => {
    if (busy) return;
    setOpen(false);
    setError(null);
  };

  const confirm = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.admin.deleteUser(userId);
      toast.success(`${name}’s account was deleted.`);
      navigate(backTo, { replace: true });
    } catch (e) {
      setError(errorMessage(e, 'Could not delete this account.'));
      setBusy(false);
    }
  };

  return (
    <>
      <Button variant="danger" size="sm" icon={<Trash2 className="h-4 w-4" />} onClick={() => setOpen(true)}>
        Delete account
      </Button>
      <Modal
        open={open}
        onClose={close}
        title={`Delete ${name}?`}
        subtitle="This permanently removes the account and cannot be undone."
        size="sm"
        footer={
          <>
            <Button variant="secondary" onClick={close} disabled={busy}>Cancel</Button>
            <Button variant="danger" loading={busy} onClick={() => void confirm()}>Delete permanently</Button>
          </>
        }
      >
        <div className="space-y-3 text-sm text-muted">
          <p>
            The {role}’s profile, sign-in, tickets, proposals, reviews and finished projects (including their chats, files and
            milestones) will be deleted. Finished projects also disappear for the other party.
          </p>
          <p>Accounts with an active or disputed project can’t be deleted until that work is resolved or cancelled.</p>
          {error && <p role="alert" className="rounded-lg bg-blush px-3 py-2 font-medium text-bad">{error}</p>}
        </div>
      </Modal>
    </>
  );
}
