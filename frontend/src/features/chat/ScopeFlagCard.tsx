import { AlertTriangle, CheckCircle2, Clock, FilePlus2, XCircle } from 'lucide-react';
import { Button, Pill } from '../../components/ui/primitives';
import { cn, timeAgo } from '../../lib/utils';
import type { Message, ScopeFlagMeta } from '../../types';

export function ScopeFlagCard({
  message,
  myRole,
  busy,
  onAdd,
  onAcceptChangeRequest,
  onDismiss,
}: {
  message: Message;
  myRole?: 'client' | 'freelancer';
  busy: 'add' | 'accept_cr' | 'dismiss' | null;
  onAdd: () => void;
  onAcceptChangeRequest?: (changeRequestId: string) => void;
  onDismiss: () => void;
}) {
  const meta = message.meta as ScopeFlagMeta;
  const open = meta.status === 'open';
  const pendingApproval = meta.status === 'pending_approval';
  const accepted = meta.status === 'accepted';

  const iHaveAccepted =
    (myRole === 'client' && Boolean(meta.client_accepted)) ||
    (myRole === 'freelancer' && Boolean(meta.freelancer_accepted));

  return (
    <div
      className={cn(
        'my-2 rounded-2xl border p-4 text-sm',
        open || pendingApproval
          ? 'border-[#E6C78A] bg-amber-soft/70'
          : accepted
            ? 'border-ok/30 bg-ok-soft/60'
            : 'border-line bg-paper-2/70 opacity-75',
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 font-semibold">
          {accepted ? (
            <CheckCircle2 className="h-4 w-4 text-ok" />
          ) : pendingApproval ? (
            <Clock className="h-4 w-4 text-[#B86A0C]" />
          ) : (
            <AlertTriangle className="h-4 w-4 text-[#B86A0C]" />
          )}
          <span>
            {open
              ? 'Scope Guard · Possible scope change detected'
              : pendingApproval
                ? 'Scope Change · Waiting for dual approval'
                : accepted
                  ? 'Scope Change · Approved by both parties'
                  : 'Scope Guard · Dismissed'}
          </span>
        </div>
        <div className="flex items-center gap-2">
          <Pill tone={accepted ? 'green' : pendingApproval || open ? 'amber' : 'neutral'}>{meta.change_type}</Pill>
          <span className="text-[11px] text-muted-soft">{timeAgo(message.created_at)}</span>
        </div>
      </div>

      <blockquote className="mt-2.5 border-l-2 border-[#D99B26] pl-3 text-xs italic text-ink/90">
        “{meta.quote}”
      </blockquote>
      <p className="mt-2 text-xs leading-relaxed text-muted">{meta.explanation || meta.reason || 'Potential change to agreed brief scope.'}</p>

      {(pendingApproval || accepted) && (
        <div className="mt-2.5 flex flex-wrap gap-2 text-[11px]">
          <Pill tone={meta.client_accepted ? 'green' : 'neutral'}>
            Client {meta.client_accepted ? 'accepted' : 'pending'}
          </Pill>
          <Pill tone={meta.freelancer_accepted ? 'green' : 'neutral'}>
            Freelancer {meta.freelancer_accepted ? 'accepted' : 'pending'}
          </Pill>
        </div>
      )}

      {open && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            icon={<FilePlus2 className="h-3.5 w-3.5" />}
            loading={busy === 'add'}
            disabled={busy !== null}
            onClick={onAdd}
          >
            Propose as Change Request
          </Button>
          <Button
            size="sm"
            variant="ghost"
            icon={<XCircle className="h-3.5 w-3.5" />}
            loading={busy === 'dismiss'}
            disabled={busy !== null}
            onClick={onDismiss}
          >
            Dismiss
          </Button>
        </div>
      )}

      {pendingApproval && meta.change_request_id && onAcceptChangeRequest && !iHaveAccepted && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            icon={<CheckCircle2 className="h-3.5 w-3.5" />}
            loading={busy === 'accept_cr'}
            disabled={busy !== null}
            onClick={() => onAcceptChangeRequest(meta.change_request_id!)}
          >
            Accept Change Request (Creates New Brief Version)
          </Button>
        </div>
      )}

      {pendingApproval && iHaveAccepted && (
        <p className="mt-2.5 text-xs font-medium text-muted">
          You accepted this change request. Waiting for the other party to confirm before creating the new brief version.
        </p>
      )}
    </div>
  );
}
