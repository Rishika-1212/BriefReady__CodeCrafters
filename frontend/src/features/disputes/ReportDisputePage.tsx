import { useEffect, useId, useRef, useState, useSyncExternalStore, type FormEvent } from 'react';
import { Check, ChevronDown, Database, Flag, ShieldCheck } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { api, errorMessage, getApiMode, subscribeApiMode } from '../../lib/api';
import { useAsync, useDebounced } from '../../lib/hooks';
import { cn, formatDate } from '../../lib/utils';
import { Button, Card, EmptyState, ErrorNotice, Field, LoadingBlock, Pill } from '../../components/ui/primitives';
import { useToast } from '../../components/ui/Toast';
import type { MyReport, ReportPerson, ReportProject, ReportStatus } from '../../types';

const INPUT = 'w-full rounded-xl border border-line-strong bg-surface px-3 text-sm focus:border-forest focus:outline-none disabled:opacity-60';
export const REASON_MIN = 20;
export const REASON_MAX = 2000;

const STATUS_LABEL: Record<ReportStatus, string> = {
  open: 'Submitted',
  under_review: 'Under review',
  resolved: 'Resolved',
  dismissed: 'Dismissed',
};
const STATUS_TONE: Record<ReportStatus, 'amber' | 'green' | 'neutral' | 'sand'> = {
  open: 'amber',
  under_review: 'sand',
  resolved: 'green',
  dismissed: 'neutral',
};

type Target = { kind: 'admin' } | { kind: 'user'; person: ReportPerson };

interface Option {
  key: string;
  label: string;
  hint?: string;
}

/** Small accessible combobox: type to filter, arrow keys + Enter or click to choose. */
function SearchSelect({
  label, placeholder, options, selectedKey, onSelect, onQuery, loading, disabled, emptyText,
}: {
  label: string;
  placeholder: string;
  options: Option[];
  selectedKey: string | null;
  onSelect: (key: string) => void;
  onQuery?: (q: string) => void;
  loading?: boolean;
  disabled?: boolean;
  emptyText: string;
}) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const [active, setActive] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const listId = useId();
  const selected = options.find((o) => o.key === selectedKey) ?? null;

  useEffect(() => {
    const close = (e: MouseEvent) => {
      if (root.current && !root.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, []);

  // Remote lists (people) are filtered by the server through onQuery; local lists are filtered here.
  const shown = onQuery ? options : options.filter((o) => `${o.label} ${o.hint ?? ''}`.toLowerCase().includes(text.trim().toLowerCase()));

  const choose = (o: Option) => {
    onSelect(o.key);
    setText('');
    setOpen(false);
  };

  return (
    <div ref={root} className="relative">
      <input
        role="combobox"
        aria-label={label}
        aria-expanded={open}
        aria-controls={listId}
        aria-autocomplete="list"
        disabled={disabled}
        className={`${INPUT} h-10 pr-9`}
        placeholder={selected && !open ? selected.label : placeholder}
        value={open ? text : selected ? selected.label : ''}
        onFocus={() => {
          setOpen(true);
          onQuery?.(text);
        }}
        onChange={(e) => {
          setText(e.target.value);
          setOpen(true);
          setActive(0);
          onQuery?.(e.target.value);
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            setOpen(true);
            setActive((i) => Math.min(i + 1, Math.max(shown.length - 1, 0)));
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setActive((i) => Math.max(i - 1, 0));
          } else if (e.key === 'Enter' && open && shown[active]) {
            e.preventDefault();
            choose(shown[active]);
          } else if (e.key === 'Escape') {
            setOpen(false);
          }
        }}
      />
      <ChevronDown className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-soft" />
      {open && (
        <ul id={listId} role="listbox" aria-label={`${label} options`} className="absolute z-20 mt-1 max-h-64 w-full overflow-auto rounded-xl border border-line bg-white p-1 shadow-lift">
          {loading && <li className="px-3 py-2 text-xs text-muted">Searching…</li>}
          {!loading && shown.length === 0 && <li className="px-3 py-2 text-xs text-muted">{emptyText}</li>}
          {shown.map((o, i) => (
            <li
              key={o.key}
              role="option"
              aria-selected={o.key === selectedKey}
              onMouseDown={(e) => {
                e.preventDefault();
                choose(o);
              }}
              onMouseEnter={() => setActive(i)}
              className={cn('flex cursor-pointer items-center justify-between gap-3 rounded-lg px-3 py-2 text-sm', i === active && 'bg-forest-mist')}
            >
              <span className="min-w-0">
                <span className="block truncate font-medium text-ink">{o.label}</span>
                {o.hint && <span className="block truncate text-xs text-muted">{o.hint}</span>}
              </span>
              {o.key === selectedKey && <Check className="h-4 w-4 shrink-0 text-forest" />}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const NONE_KEY = '__none__';
const ADMIN_KEY = '__admin__';

export default function ReportDisputePage() {
  const { viewRole } = useAuth();
  const toast = useToast();
  const mode = useSyncExternalStore(subscribeApiMode, getApiMode, getApiMode);
  const live = mode === 'live';
  const reporterIsFreelancer = viewRole === 'freelancer';
  const otherRole = reporterIsFreelancer ? 'client' : 'freelancer';

  const [target, setTarget] = useState<Target | null>(null);
  const [projectId, setProjectId] = useState<string>(NONE_KEY);
  const [reason, setReason] = useState('');
  const [touched, setTouched] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [query, setQuery] = useState('');
  const debouncedQuery = useDebounced(query, 250);

  const people = useAsync(() => (live ? api.reports.people(debouncedQuery) : Promise.resolve([] as ReportPerson[])), [live, debouncedQuery]);
  const withUser = target?.kind === 'user' ? target.person.id : null;
  const projects = useAsync(
    () => (live && target ? api.reports.projects(withUser) : Promise.resolve([] as ReportProject[])),
    [live, target?.kind, withUser],
  );
  const mine = useAsync(() => api.reports.mine(), [live]);

  const personOptions: Option[] = [
    ...((!query.trim() || 'admin'.includes(query.trim().toLowerCase()))
      ? [{ key: ADMIN_KEY, label: 'Admin (BriefReady team)', hint: 'Report to the platform administrators' }]
      : []),
    ...(people.data ?? []).map((p) => ({ key: p.id, label: p.name, hint: [p.email_hint, p.role === 'client' ? 'Client' : 'Freelancer'].filter(Boolean).join(' · ') })),
  ];
  const selectedPersonKey = target ? (target.kind === 'admin' ? ADMIN_KEY : target.person.id) : null;
  const personOptionsWithSelection =
    target?.kind === 'user' && !personOptions.some((o) => o.key === target.person.id)
      ? [...personOptions, { key: target.person.id, label: target.person.name, hint: target.person.email_hint ?? undefined }]
      : personOptions;

  const projectOptions: Option[] = [
    { key: NONE_KEY, label: 'None', hint: 'Not about a specific project' },
    ...(projects.data ?? []).map((p) => ({
      key: p.id,
      label: p.title,
      hint: [p.status.replace('_', ' '), p.counterpart_name].filter(Boolean).join(' · '),
    })),
  ];

  const reasonLen = reason.trim().length;
  const reasonError = reasonLen < REASON_MIN ? `Describe the issue in at least ${REASON_MIN} characters (${reasonLen}/${REASON_MIN}).` : reasonLen > REASON_MAX ? `Keep it under ${REASON_MAX} characters.` : null;
  const targetError = target ? null : 'Select who you are reporting.';

  const onSelectPerson = (key: string) => {
    setProjectId(NONE_KEY);
    if (key === ADMIN_KEY) return setTarget({ kind: 'admin' });
    const person = (people.data ?? []).find((p) => p.id === key);
    if (person) setTarget({ kind: 'user', person });
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setTouched(true);
    if (targetError || reasonError) return;
    setSubmitting(true);
    try {
      await api.reports.submit({
        target_type: target!.kind,
        reported_user_id: target!.kind === 'user' ? target!.person.id : null,
        ticket_id: projectId === NONE_KEY ? null : projectId,
        reason: reason.trim(),
      });
      toast.success('Your report was sent to the admin team.');
      setTarget(null);
      setProjectId(NONE_KEY);
      setReason('');
      setQuery('');
      setTouched(false);
      mine.reload();
    } catch (err) {
      toast.error(errorMessage(err, 'Could not submit the report.'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="mx-auto max-w-3xl space-y-6 p-6">
      <div>
        <h1 className="flex items-center gap-2 font-display text-2xl font-bold text-ink">
          <Flag className="h-6 w-6 text-forest" /> Report Dispute
        </h1>
        <p className="mt-1 text-sm text-muted">
          Tell the admin team about a problem with a {otherRole}, or ask the admins for help directly. Reports are reviewed by an administrator; they don’t pause or change any project.
        </p>
      </div>

      {!live ? (
        <EmptyState
          icon={<Database className="h-6 w-6" />}
          title="Live data only"
          body="Reports are saved in the BriefReady database and sent to the admin team, so this needs the live backend. Demo mode has no real accounts to report."
        />
      ) : (
        <Card className="p-6">
          <form onSubmit={(e) => void submit(e)} className="space-y-5" noValidate>
            <Field label="Select person to report" error={touched ? targetError : null} hint={`Search ${otherRole}s by name or email, or choose Admin.`}>
              <SearchSelect
                label="Person to report"
                placeholder={`Search ${otherRole}s by name or email…`}
                options={personOptionsWithSelection}
                selectedKey={selectedPersonKey}
                onSelect={onSelectPerson}
                onQuery={setQuery}
                loading={people.loading}
                emptyText={`No ${otherRole} matches “${query.trim()}”.`}
              />
            </Field>

            <Field label="Select project (optional)" hint={target ? 'Only your own projects that involve this person are listed.' : 'Choose who you are reporting first.'}>
              <SearchSelect
                label="Project"
                placeholder="None"
                options={projectOptions}
                selectedKey={projectId}
                onSelect={setProjectId}
                loading={projects.loading}
                disabled={!target}
                emptyText="No matching projects."
              />
            </Field>

            <Field label="Describe the issue" error={touched ? reasonError : null}>
              <textarea
                aria-label="Describe the issue"
                rows={6}
                maxLength={REASON_MAX + 200}
                className={`${INPUT} resize-y p-3`}
                placeholder="Explain the issue you are facing..."
                value={reason}
                onChange={(e) => setReason(e.target.value)}
              />
              <span className={cn('mt-1 block text-right text-xs', reasonLen > REASON_MAX ? 'text-bad' : 'text-muted-soft')}>
                {reasonLen}/{REASON_MAX}
              </span>
            </Field>

            <div className="flex items-center justify-between gap-3">
              <p className="flex items-center gap-1.5 text-xs text-muted"><ShieldCheck className="h-4 w-4" /> Only you and the admin team can see this report.</p>
              <Button type="submit" loading={submitting}>Submit Dispute</Button>
            </div>
          </form>
        </Card>
      )}

      {live && (
        <section aria-label="Your reports" className="space-y-3">
          <h2 className="font-display text-lg font-semibold text-ink">Your reports</h2>
          {mine.loading && !mine.data && <LoadingBlock label="Loading your reports…" />}
          {mine.error && <ErrorNotice message={mine.error} onRetry={mine.reload} />}
          {mine.data && mine.data.length === 0 && <p className="text-sm text-muted">You haven’t submitted any reports yet.</p>}
          {(mine.data ?? []).map((r: MyReport) => (
            <Card key={r.id} className="p-4">
              <div className="flex flex-wrap items-center gap-2">
                <Pill tone={STATUS_TONE[r.status]}>{STATUS_LABEL[r.status]}</Pill>
                <span className="text-sm font-medium text-ink">
                  {r.reported_target === 'admin' ? 'Admin team' : r.reported_name ?? 'Deleted user'}
                </span>
                <span className="text-xs text-muted-soft">· {r.ticket_title ?? 'No project associated'} · {formatDate(r.created_at)}</span>
              </div>
              <p className="mt-2 whitespace-pre-line text-sm text-muted">{r.reason}</p>
            </Card>
          ))}
        </section>
      )}
    </div>
  );
}
