import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, BadgeCheck, ChevronDown, ClipboardPaste, Download, FileJson, FileText, Send } from 'lucide-react';
import { api } from '../../lib/api';
import { briefToJson, briefToMarkdown, buildQuestions, computeScenario, countItems, defaultScenario } from '../../lib/analysis';
import { useAsync } from '../../lib/hooks';
import { cn, downloadFile, errorMessage, slugify } from '../../lib/utils';
import { StatCard } from '../../components/StatCard';
import { Gauge } from '../../components/ui/Gauge';
import { Button, Card, EmptyState, ErrorNotice, Pill } from '../../components/ui/primitives';
import { useToast } from '../../components/ui/Toast';
import { PublishTicketModal } from '../tickets/PublishTicketModal';
import type { Brief, Deliverable } from '../../types';
import { DeliverablesPanel } from './DeliverablesPanel';
import { ItemsPanel } from './ItemsPanel';
import { QuestionsPanel } from './QuestionsPanel';
import { ReceiptPane } from './ReceiptPane';
import { ReplyDrawer } from './ReplyDrawer';
import { STATUS_PILL } from './BriefHome';
import { WhatIfPlayground } from './WhatIfPlayground';

export default function AnalysisResult() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const toast = useToast();
  const { data: brief, loading, error, reload, setData } = useAsync(() => api.briefs.get(id), [id]);

  const [activeId, setActiveId] = useState<string | null>(null);
  const [replyOpen, setReplyOpen] = useState(false);
  const [publishOpen, setPublishOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [enabled, setEnabled] = useState<Record<string, boolean>>({});
  const [title, setTitle] = useState('');
  const [savingTitle, setSavingTitle] = useState(false);
  const [savingDeliverables, setSavingDeliverables] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [retryAction, setRetryAction] = useState<(() => void) | null>(null);
  const saveTimer = useRef<ReturnType<typeof setTimeout>>();
  const aliveRef = useRef(true);
  const activeIdRef = useRef(id);
  const confirmedDeliverablesRef = useRef<Deliverable[] | null>(null);

  useEffect(() => {
    aliveRef.current = true;
    activeIdRef.current = id;
    setSaveError(null);
    setRetryAction(null);
    setSavingTitle(false);
    setSavingDeliverables(false);
    confirmedDeliverablesRef.current = null;
    return () => {
      aliveRef.current = false;
      clearTimeout(saveTimer.current);
    };
  }, [id]);

  useEffect(() => {
    if (!brief) return;
    setEnabled(defaultScenario(brief));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [brief?.id, brief?.readiness_score, brief?.items.length]);

  useEffect(() => {
    if (brief) {
      setTitle(brief.title);
      confirmedDeliverablesRef.current = brief.deliverables;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [brief?.id]);

  const scenario = useMemo(() => (brief ? computeScenario(brief, enabled) : null), [brief, enabled]);
  const counts = useMemo(() => countItems(brief?.items ?? []), [brief]);
  const questions = useMemo(() => buildQuestions(brief?.items ?? [], brief), [brief]);

  if (loading && !brief) {
    return (
      <div className="mx-auto max-w-[1280px] animate-pulse space-y-6 px-5 pb-20 pt-8 sm:px-8" aria-label="Loading brief analysis">
        <div className="h-9 w-72 rounded-xl bg-sand-deep" />
        <div className="grid gap-6 lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
          <div className="h-[420px] rounded-2xl border border-line bg-[#FBF8EE] p-5" />
          <div className="space-y-4">
            <div className="h-44 rounded-2xl border border-line bg-white p-5" />
            <div className="h-64 rounded-2xl border border-line bg-white p-5" />
          </div>
        </div>
      </div>
    );
  }
  if (error || !brief || !scenario) {
    return (
      <div className="mx-auto max-w-xl px-6 py-16">
        <EmptyState
          title="We could not open this brief"
          body={error ?? 'It may have been removed.'}
          action={
            <div className="flex gap-2">
              <Button variant="secondary" onClick={reload}>Try again</Button>
              <Button onClick={() => navigate('/')}>New analysis</Button>
            </div>
          }
        />
      </div>
    );
  }

  const locked = brief.status === 'completed';
  const pill = STATUS_PILL[brief.status];
  const tbcCount = counts.unclear + counts.missing;

  const commitDeliverables = async (targetId: string, next: Deliverable[]) => {
    if (savingDeliverables) return;
    setSavingDeliverables(true);
    setSaveError(null);
    setRetryAction(null);
    try {
      const updated = await api.briefs.update(targetId, { deliverables: next });
      if (!aliveRef.current || activeIdRef.current !== targetId) return;
      confirmedDeliverablesRef.current = updated.deliverables;
      setData(updated);
    } catch (e: unknown) {
      if (!aliveRef.current || activeIdRef.current !== targetId) return;
      const rollback = confirmedDeliverablesRef.current ?? brief.deliverables;
      setData((cur) => (cur ? { ...cur, deliverables: rollback } : cur));
      const msg = errorMessage(e, 'Could not save deliverables.');
      setSaveError(msg);
      setRetryAction(() => () => void commitDeliverables(targetId, next));
      toast.error(msg);
    } finally {
      if (aliveRef.current && activeIdRef.current === targetId) {
        setSavingDeliverables(false);
      }
    }
  };

  const saveDeliverables = (next: Deliverable[]) => {
    if (savingDeliverables) return;
    const targetId = brief.id;
    setData({ ...brief, deliverables: next });
    clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => {
      void commitDeliverables(targetId, next);
    }, 600);
  };

  const saveTitle = async (overrideTitle?: string) => {
    if (savingTitle) return;
    const t = (overrideTitle ?? title).trim();
    if (!t || t === brief.title) {
      setTitle(brief.title);
      return;
    }
    const targetId = brief.id;
    const prevTitle = brief.title;
    setSavingTitle(true);
    setSaveError(null);
    setRetryAction(null);
    try {
      const updated = await api.briefs.update(targetId, { title: t });
      if (!aliveRef.current || activeIdRef.current !== targetId) return;
      setData(updated);
      setTitle(updated.title);
    } catch (e: unknown) {
      if (!aliveRef.current || activeIdRef.current !== targetId) return;
      setTitle(prevTitle);
      const msg = errorMessage(e, 'Could not rename the brief.');
      setSaveError(msg);
      setRetryAction(() => () => void saveTitle(t));
      toast.error(msg);
    } finally {
      if (aliveRef.current && activeIdRef.current === targetId) {
        setSavingTitle(false);
      }
    }
  };

  const exportAs = (kind: 'md' | 'json') => {
    const base = slugify(brief.title);
    if (kind === 'md') downloadFile(`${base}.md`, briefToMarkdown(brief), 'text/markdown');
    else downloadFile(`${base}.json`, briefToJson(brief), 'application/json');
    setExportOpen(false);
    toast.success(`Exported ${base}.${kind === 'md' ? 'md' : 'json'}`);
  };

  return (
    <div className="mx-auto max-w-[1280px] px-5 pb-20 pt-6 sm:px-8">
      <Link to="/projects" className="inline-flex items-center gap-1.5 text-sm font-medium text-muted hover:text-forest">
        <ArrowLeft className="h-4 w-4" /> My Projects
      </Link>

      <header className="mt-3 flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 flex-1">
          <input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            onBlur={() => void saveTitle()}
            onKeyDown={(e) => {
              if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
            }}
            aria-label="Brief title"
            disabled={locked}
            className="w-full rounded-lg bg-transparent font-display text-[32px] font-semibold leading-tight tracking-tight text-forest outline-none hover:bg-black/[.03] focus:bg-white/70 sm:text-[38px]"
          />
          <div className="mt-1 flex flex-wrap items-center gap-2 px-1">
            <Pill tone={pill.tone}>{pill.label}</Pill>
            {brief.is_demo && <Pill tone="neutral">Demo data</Pill>}
            <span className="text-sm text-muted">Verbatim receipt on the left, analysis on the right.</span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button variant="secondary" icon={<ClipboardPaste className="h-4 w-4" />} onClick={() => setReplyOpen(true)} disabled={locked}>
            Paste Client Reply
            {tbcCount > 0 && <span className="ml-1 rounded-full bg-[#FBF0DC] px-1.5 text-[11px] text-[#9A5A08]">{tbcCount} TBC</span>}
          </Button>
          <div className="relative">
            <Button variant="secondary" icon={<Download className="h-4 w-4" />} iconRight={<ChevronDown className="h-3.5 w-3.5" />} onClick={() => setExportOpen((o) => !o)} aria-expanded={exportOpen}>
              Export Brief
            </Button>
            {exportOpen && (
              <>
                <div className="fixed inset-0 z-10" onClick={() => setExportOpen(false)} />
                <div className="absolute right-0 z-20 mt-2 w-52 animate-pop overflow-hidden rounded-xl border border-line bg-white shadow-lift">
                  <button onClick={() => exportAs('md')} className="flex w-full items-center gap-2.5 px-4 py-2.5 text-left text-sm hover:bg-sage">
                    <FileText className="h-4 w-4 text-muted" /> Markdown (.md)
                  </button>
                  <button onClick={() => exportAs('json')} className="flex w-full items-center gap-2.5 px-4 py-2.5 text-left text-sm hover:bg-sage">
                    <FileJson className="h-4 w-4 text-muted" /> JSON (.json)
                  </button>
                </div>
              </>
            )}
          </div>
          {brief.status === 'published' || brief.status === 'completed' ? (
            <Button variant="soft" icon={<BadgeCheck className="h-4 w-4" />} onClick={() => navigate('/tickets')}>
              {brief.status === 'completed' ? 'Project completed' : 'Published as ticket'}
            </Button>
          ) : (
            <Button icon={<Send className="h-4 w-4" />} onClick={() => setPublishOpen(true)}>
              Publish as Verified Ticket
            </Button>
          )}
        </div>
      </header>

      {saveError && (
        <div
          role="alert"
          className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-bad/30 bg-bad-soft/60 px-3.5 py-2.5 text-xs text-bad"
        >
          <span>{saveError}</span>
          {retryAction && (
            <Button size="sm" variant="secondary" onClick={retryAction} disabled={savingTitle || savingDeliverables}>
              Retry
            </Button>
          )}
        </div>
      )}

      <div className="mt-7 grid gap-6 lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
        <div className="lg:sticky lg:top-6 lg:self-start">
          <ReceiptPane brief={brief} activeId={activeId} />
        </div>

        <div className="space-y-6">
          <Card className="p-5">
            <div className="grid items-center gap-5 sm:grid-cols-[240px_1fr]">
              <div>
                <h2 className="mb-1 text-center font-sans text-sm font-bold">Clarification Readiness Score</h2>
                <Gauge value={scenario.score} />
                {scenario.changed && (
                  <p className="mt-1 text-center text-xs text-[#B86A0C]">
                    Scenario view · baseline {scenario.baselineScore}%
                  </p>
                )}
              </div>
              <div className="grid gap-2.5">
                <StatCard status="confirmed" count={counts.confirmed} className="!py-3" />
                <StatCard status="unclear" count={counts.unclear} className="!py-3" />
                <StatCard status="missing" count={counts.missing} className="!py-3" />
              </div>
            </div>
          </Card>

          <ItemsPanel items={brief.items} counts={counts} activeId={activeId} onSelect={setActiveId} />

          <WhatIfPlayground brief={brief} enabled={enabled} onChange={setEnabled} scenario={scenario} />

          <QuestionsPanel title={brief.title} questions={questions} onPasteReply={() => setReplyOpen(true)} />

          <DeliverablesPanel deliverables={brief.deliverables} onChange={saveDeliverables} locked={locked} />

          {brief.change_requests.length > 0 && (
            <Card tone="sand" className="p-5">
              <h2 className="font-sans text-lg font-bold">Change requests</h2>
              <ul className="mt-3 space-y-2">
                {brief.change_requests.map((c) => (
                  <li key={c.id} className={cn('rounded-xl border border-[#E6DAC0] bg-white/70 px-3.5 py-2.5')}>
                    <p className="text-sm font-semibold">{c.title}</p>
                    <p className="mt-0.5 text-xs italic text-muted">“{c.quote}”</p>
                  </li>
                ))}
              </ul>
            </Card>
          )}

          {error && <ErrorNotice message={error} onRetry={reload} />}
        </div>
      </div>

      <ReplyDrawer open={replyOpen} onClose={() => setReplyOpen(false)} brief={brief} onApplied={(b: Brief) => setData(b)} />
      <PublishTicketModal
        open={publishOpen}
        onClose={() => setPublishOpen(false)}
        brief={brief}
        onDone={(_ticket, published) => {
          setPublishOpen(false);
          if (published) setData({ ...brief, status: 'published' });
          navigate('/tickets');
        }}
      />
    </div>
  );
}
