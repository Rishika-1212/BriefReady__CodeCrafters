import { useEffect, useState } from 'react';
import { ShieldCheck } from 'lucide-react';
import { Modal } from '../../components/ui/overlays';
import { Button, Field, Stars } from '../../components/ui/primitives';
import { useToast } from '../../components/ui/Toast';
import { api, errorMessage } from '../../lib/api';
import type { Review } from '../../types';

export function ReviewModal({
  open,
  onClose,
  serverId,
  revieweeName,
  onCreated,
}: {
  open: boolean;
  onClose: () => void;
  serverId: string;
  revieweeName: string;
  onCreated: (r: Review) => void;
}) {
  const toast = useToast();
  const [rating, setRating] = useState(5);
  const [comment, setComment] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open) {
      setRating(5);
      setComment('');
    }
  }, [open]);

  const submit = async () => {
    setSaving(true);
    try {
      const review = await api.reviews.create(serverId, { rating, comment: comment.trim() });
      onCreated(review);
      if (review.counts_for_ranking) {
        toast.success('Review posted and counted toward ranking.');
      } else {
        toast.success(`Review posted (${review.ineligible_reason ?? 'excluded from ranking'}).`);
      }
      onClose();
    } catch (e) {
      toast.error(errorMessage(e, 'Could not submit review.'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={`Review ${revieweeName}`}
      footer={
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button loading={saving} onClick={() => void submit()}>
            Submit review
          </Button>
        </div>
      }
    >
      <div className="space-y-4">
        <Field label="Rating">
          <Stars value={rating} onChange={setRating} size={24} />
        </Field>
        <Field label="Comment (optional)">
          <textarea
            rows={4}
            className="w-full rounded-xl border border-line-strong bg-surface p-3 text-sm focus:border-forest focus:outline-none"
            placeholder="How was communication, delivery quality and turnaround?"
            value={comment}
            onChange={(e) => setComment(e.target.value)}
          />
        </Field>
        <p className="flex items-start gap-2 rounded-xl bg-paper-2 p-2.5 text-xs text-muted">
          <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-forest" />
          <span>
            Anti-gaming check: reviews count toward ranking when both emails are verified, your account is at least 7 days old, the project lasted at least 3 days, and it is your first review for this user.
          </span>
        </p>
      </div>
    </Modal>
  );
}
