import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Download, FileText, Loader2, Lock, Paperclip, SendHorizonal } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { api } from '../../lib/api';
import { cn, errorMessage, formatBytes, formatWhen } from '../../lib/utils';
import { Avatar, LoadingBlock, Pill } from '../../components/ui/primitives';
import { useToast } from '../../components/ui/Toast';
import type { Channel, FileMeta, Message, ProjectServer } from '../../types';
import { subscribeToMessages } from './realtime';
import { ScopeFlagCard } from './ScopeFlagCard';
import { UPLOAD_ACCEPT, discardDeliverable, resolveFileUrl, uploadDeliverable } from './storage';

function mergeById(base: Message[], extra: Message[]): Message[] {
  const map = new Map(base.map((m) => [m.id, m]));
  extra.forEach((m) => map.set(m.id, m));
  return Array.from(map.values()).sort((a, b) => +new Date(a.created_at) - +new Date(b.created_at));
}

function dayLabel(iso: string): string {
  const d = new Date(iso);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return 'Today';
  const y = new Date(now);
  y.setDate(now.getDate() - 1);
  if (d.toDateString() === y.toDateString()) return 'Yesterday';
  return d.toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'short' });
}

function FileCard({ meta }: { meta: FileMeta }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const open = async () => {
    setBusy(true);
    try {
      const url = await resolveFileUrl(meta);
      if (url) window.open(url, '_blank', 'noopener');
      else toast.info('This sample file only exists in demo data, so there is nothing to download.');
    } catch (e) {
      toast.error(errorMessage(e, 'Could not open the file.'));
    } finally {
      setBusy(false);
    }
  };
  return (
    <button onClick={() => void open()} className="mt-1 flex w-full max-w-sm items-center gap-3 rounded-xl border border-line bg-white/80 px-3.5 py-3 text-left transition-colors hover:border-forest/40">
      <span className="flex h-10 w-10 items-center justify-center rounded-lg bg-sage text-forest"><FileText className="h-5 w-5" /></span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-semibold">{meta.name}</span>
        <span className="block text-xs text-muted-soft">{formatBytes(meta.size)}</span>
      </span>
      {busy ? <Loader2 className="h-4 w-4 animate-spin text-muted" /> : <Download className="h-4 w-4 text-muted" />}
    </button>
  );
}

export function ChatPanel({
  channel,
  server,
  pinned,
  onServerUpdate,
  onRefresh,
}: {
  channel: Channel;
  server: ProjectServer;
  pinned?: ReactNode;
  onServerUpdate: (s: ProjectServer) => void;
  onRefresh: () => void;
}) {
  const { user } = useAuth();
  const toast = useToast();
  const [messages, setMessages] = useState<Message[]>([]);
  const [loading, setLoading] = useState(true);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [flagBusy, setFlagBusy] = useState<{ id: string; action: 'add' | 'accept_cr' | 'dismiss' } | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const stickToBottom = useRef(true);
  const refreshRef = useRef(onRefresh);
  refreshRef.current = onRefresh;

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setMessages([]);
    stickToBottom.current = true;
    api.servers
      .messages(channel.id)
      .then((rows) => {
        if (!alive) return;
        setMessages((cur) => mergeById(rows, cur));
        setLoading(false);
      })
      .catch((e: unknown) => {
        if (!alive) return;
        setLoading(false);
        toast.error(errorMessage(e, 'Could not load messages.'));
      });
    const unsub = subscribeToMessages(channel.id, {
      onInsert: (m) => {
        setMessages((cur) => mergeById(cur, [m]));
        if (m.kind === 'system') refreshRef.current();
      },
      onUpdate: (m) => setMessages((cur) => mergeById(cur, [m])),
    });
    return () => {
      alive = false;
      unsub();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [channel.id]);

  useEffect(() => {
    const el = scroller.current;
    if (el && stickToBottom.current) el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
  }, [messages.length, loading]);

  const onScroll = () => {
    const el = scroller.current;
    if (el) stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
  };

  const send = useCallback(async () => {
    const body = draft.trim();
    if (!body || sending) return;
    setSending(true);
    try {
      const m = await api.servers.sendMessage(channel.id, { body });
      stickToBottom.current = true;
      setMessages((cur) => mergeById(cur, [m]));
      setDraft('');
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setSending(false);
    }
  }, [draft, sending, channel.id, toast]);

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void send();
    }
  };

  const onFile = async (file: File | undefined) => {
    if (!file) return;
    setUploading(true);
    try {
      const meta = await uploadDeliverable(server.id, file);
      let m: Message;
      try {
        m = await api.servers.sendMessage(channel.id, { kind: 'file', body: file.name, meta });
      } catch (sendErr) {
        await discardDeliverable(server.id, meta); // don't leave an orphaned file behind
        throw sendErr;
      }
      stickToBottom.current = true;
      setMessages((cur) => mergeById(cur, [m]));
      toast.success(`${file.name} uploaded.`);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const resolve = async (m: Message, action: 'add' | 'dismiss') => {
    setFlagBusy({ id: m.id, action });
    try {
      const res = await api.servers.resolveFlag(server.id, m.id, action === 'add' ? 'accept' : 'dismiss');
      setMessages((cur) => mergeById(cur, [res.message]));
      onServerUpdate(res.server);
      toast.success(
        action === 'add'
          ? 'Change request opened. Both client and freelancer must accept to create the new brief version.'
          : 'Alert dismissed.',
      );
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setFlagBusy(null);
    }
  };

  const acceptChangeRequest = async (m: Message, changeRequestId: string) => {
    setFlagBusy({ id: m.id, action: 'accept_cr' });
    try {
      const res = await api.servers.acceptChangeRequest(changeRequestId, server.id);
      onServerUpdate(res.server);
      if (res.brief_version) {
        const ver = typeof res.brief_version === 'number' ? res.brief_version : res.brief_version.version_number;
        toast.success(`Change request approved! Brief v${ver} created.`);
      } else {
        toast.success('Accepted. Waiting for the other party to approve.');
      }
      const freshMsgs = await api.servers.messages(channel.id);
      setMessages(freshMsgs);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setFlagBusy(null);
    }
  };

  const ownerId = server.client_id ?? server.owner_id;
  const roleOf = (id: string | null): 'Client' | 'Freelancer' | null => (id === ownerId ? 'Client' : id === server.freelancer_id ? 'Freelancer' : null);
  const readOnly = channel.read_only;
  const canUpload = channel.kind === 'deliverables';

  let lastDay = '';
  let lastSender: string | null = null;
  let lastTime = 0;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div ref={scroller} onScroll={onScroll} className="scroll-thin min-h-0 flex-1 overflow-y-auto px-4 py-4 sm:px-6">
        {pinned && <div className="mb-6">{pinned}</div>}
        {loading ? (
          <LoadingBlock label="Loading messages…" />
        ) : messages.length === 0 && !readOnly ? (
          <div className="py-16 text-center text-sm text-muted">
            <p className="font-display text-xl font-semibold text-ink">This is the start of #{channel.name}</p>
            <p className="mt-1">{canUpload ? 'Upload deliverables here so everyone has the same files.' : 'Say hello. Anything that drifts from the brief will be flagged.'}</p>
          </div>
        ) : (
          messages.map((m) => {
            const label = dayLabel(m.created_at);
            const showDay = label !== lastDay;
            lastDay = label;
            const t = +new Date(m.created_at);
            const grouped = !showDay && m.kind === 'text' && m.sender_id === lastSender && t - lastTime < 5 * 60_000;
            lastSender = m.kind === 'text' || m.kind === 'file' ? m.sender_id : null;
            lastTime = t;
            const role = roleOf(m.sender_id);
            return (
              <div key={m.id}>
                {showDay && (
                  <div className="my-4 flex items-center gap-3 text-[11px] font-semibold text-muted-soft">
                    <span className="h-px flex-1 bg-line" /> {label} <span className="h-px flex-1 bg-line" />
                  </div>
                )}
                {m.kind === 'system' ? (
                  <p className="my-2 text-center text-xs text-muted">{m.body}</p>
                ) : m.kind === 'scope_flag' && m.meta ? (
                  <ScopeFlagCard
                    message={m}
                    myRole={user?.id === (server.client_id ?? server.owner_id) ? 'client' : 'freelancer'}
                    busy={flagBusy?.id === m.id ? flagBusy.action : null}
                    onAdd={() => void resolve(m, 'add')}
                    onAcceptChangeRequest={(crId) => void acceptChangeRequest(m, crId)}
                    onDismiss={() => void resolve(m, 'dismiss')}
                  />
                ) : (
                  <div className={cn('flex gap-3 rounded-lg px-1 hover:bg-black/[.02]', grouped ? 'pt-0.5' : 'pt-3')}>
                    <div className="w-10 shrink-0">{!grouped && <Avatar name={m.sender_name} size={40} />}</div>
                    <div className="min-w-0 flex-1">
                      {!grouped && (
                        <p className="flex flex-wrap items-center gap-x-2 text-sm">
                          <span className="font-bold">{m.sender_name}</span>
                          {role && <Pill tone={role === 'Client' ? 'sand' : 'green'} className="!py-0 !text-[10px]">{role}</Pill>}
                          <span className="text-xs text-muted-soft">{formatWhen(m.created_at)}</span>
                        </p>
                      )}
                      {m.kind === 'file' && m.meta ? <FileCard meta={m.meta as FileMeta} /> : <p className="whitespace-pre-wrap break-words text-[15px] leading-relaxed">{m.body}</p>}
                    </div>
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      {readOnly ? (
        <div className="flex items-center gap-2.5 border-t border-line bg-sand/60 px-6 py-3.5 text-sm text-muted">
          <Lock className="h-4 w-4 shrink-0" />
          #{channel.name} is read-only. To change scope, raise it in #general and the Scope Guard will offer to add it as a change request.
        </div>
      ) : (
        <div className="border-t border-line bg-canvas px-4 py-3 sm:px-6">
          <div className="flex items-end gap-2 rounded-2xl border border-line bg-white px-3 py-2 focus-within:border-forest focus-within:ring-2 focus-within:ring-forest/15">
            {canUpload && (
              <>
                <input ref={fileRef} type="file" accept={UPLOAD_ACCEPT} className="hidden" onChange={(e) => void onFile(e.target.files?.[0])} aria-label="Upload a deliverable" />
                <button onClick={() => fileRef.current?.click()} disabled={uploading} aria-label="Upload a deliverable" title="Upload a deliverable (up to 25 MB)" className="rounded-lg p-2 text-muted hover:bg-black/5 hover:text-forest disabled:opacity-50">
                  {uploading ? <Loader2 className="h-5 w-5 animate-spin" /> : <Paperclip className="h-5 w-5" />}
                </button>
              </>
            )}
            <textarea
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={onKey}
              rows={1}
              placeholder={canUpload ? `Message #${channel.name} or attach a file` : `Message #${channel.name}`}
              aria-label={`Message #${channel.name}`}
              className="max-h-32 min-h-[40px] flex-1 resize-none bg-transparent py-2 text-[15px] outline-none placeholder:text-muted-soft"
            />
            <button onClick={() => void send()} disabled={!draft.trim() || sending} aria-label="Send message" className="flex h-10 w-10 items-center justify-center rounded-xl bg-forest text-white transition-colors hover:bg-forest-dark disabled:opacity-40">
              {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : <SendHorizonal className="h-4 w-4" />}
            </button>
          </div>
          <p className="mt-1.5 px-1 text-[11px] text-muted-soft">Enter to send · Shift+Enter for a new line · messages are checked against the verified brief</p>
        </div>
      )}
    </div>
  );
}
