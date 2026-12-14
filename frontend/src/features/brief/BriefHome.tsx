import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { ArrowRight, BarChart3, CheckCircle2, ChevronRight, Clock, FileText, LayoutTemplate, PlayCircle, Sparkles, Wand2, Zap } from 'lucide-react';
import { api } from '../../lib/api';
import { countItems } from '../../lib/analysis';
import { useAsync } from '../../lib/hooks';
import { improveRequirement } from '../../lib/planner';
import { useToast } from '../../components/ui/Toast';
import { cn, errorMessage, formatWhen } from '../../lib/utils';
import { HeroArt, DemoArt, SprigArt, WaveBackdrop } from '../../components/Illustrations';
import { StatCard } from '../../components/StatCard';
import { Button, Card, Pill } from '../../components/ui/primitives';
import type { BriefStatus } from '../../types';
import { EXAMPLE_REQUEST } from './examples';
import { HowItWorksModal } from './HowItWorksModal';

const MAX_CHARS = 10_000;
const MIN_CHARS = 20;
const STAGES = ['Reading the request…', 'Checking it against the brief checklist…', 'Spotting vague wording…', 'Building your brief…'];

export const STATUS_PILL: Record<BriefStatus, { label: string; tone: 'neutral' | 'amber' | 'green' | 'sand' }> = {
  analysed: { label: 'Analysed', tone: 'neutral' },
  clarifying: { label: 'Clarifying', tone: 'amber' },
  verified: { label: 'Verified', tone: 'green' },
  published: { label: 'Published', tone: 'sand' },
  completed: { label: 'Completed', tone: 'green' },
};

export default function BriefHome() {
  const navigate = useNavigate();
  const location = useLocation();
  const taRef = useRef<HTMLTextAreaElement>(null);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [stage, setStage] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [demoOpen, setDemoOpen] = useState(false);
  const briefs = useAsync(() => api.briefs.list(), []);

  useEffect(() => {
    const st = location.state as { fresh?: number; prefill?: string } | null;
    if (!st?.fresh) return;
    setText(st.prefill ?? '');
    setError(null);
    taRef.current?.focus();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, [location.state]);

  useEffect(() => {
    if (!busy) {
      setStage(0);
      return;
    }
    const t = setInterval(() => setStage((s) => Math.min(s + 1, STAGES.length - 1)), 650);
    return () => clearInterval(t);
  }, [busy]);

  const totals = useMemo(() => {
    const all = (briefs.data ?? []).flatMap((b) => b.items);
    return countItems(all);
  }, [briefs.data]);

  const recent = (briefs.data ?? []).slice(0, 3);

  const toast = useToast();
  const improveText = () => {
    const out = improveRequirement(text);
    setText(out.text.slice(0, MAX_CHARS));
    toast.success(out.changes.join('. '));
  };

  const loadExample = () => {
    setText(EXAMPLE_REQUEST);
    setError(null);
    taRef.current?.focus();
  };

  const analyse = async () => {
    const trimmed = text.trim();
    if (trimmed.length < MIN_CHARS) {
      setError(`Add a little more detail (at least ${MIN_CHARS} characters) so there is something to analyse.`);
      taRef.current?.focus();
      return;
    }
    setError(null);
    setBusy(true);
    try {
      const brief = await api.briefs.analyze(trimmed);
      navigate(`/brief/${brief.id}`);
    } catch (e) {
      setError(errorMessage(e, 'The analysis failed. Please try again.'));
      setBusy(false);
    }
  };

  return (
    <div className="relative overflow-hidden">
      <WaveBackdrop className="absolute inset-x-0 top-0 h-[260px] w-full" />
      <div className="relative mx-auto max-w-[1200px] px-5 pb-16 pt-8 sm:px-8 lg:px-10 lg:pt-10">
        <section className="relative min-h-[190px] lg:min-h-[210px]">
          <h1 className="max-w-[540px] font-display text-[42px] font-bold leading-[1.05] tracking-tight text-forest sm:text-[56px]">Clarity before commitment.</h1>
          <p className="mt-4 max-w-[500px] text-base text-muted sm:text-[17px]">Turn client requests into structured, actionable project briefs.</p>
          <HeroArt className="absolute -top-6 right-[-10px] hidden w-[520px] lg:block xl:w-[560px]" />
        </section>

        <div className="mt-8 grid gap-6 lg:grid-cols-[minmax(0,1fr)_340px]">
          <div className="space-y-8">
            <Card tone="sand" className="p-5 sm:p-6">
              <div className="flex items-center gap-2 text-sm font-semibold text-ink">
                <Sparkles className="h-4 w-4 text-[#D9902B]" />
                Start a New Analysis
              </div>
              <h2 className="mt-3 font-sans text-xl font-bold">What are you looking to build?</h2>
              <textarea
                ref={taRef}
                value={text}
                maxLength={MAX_CHARS}
                onChange={(e) => {
                  setText(e.target.value);
                  if (error) setError(null);
                }}
                onKeyDown={(e) => {
                  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') void analyse();
                }}
                disabled={busy}
                placeholder="Describe the project you want to build..."
                aria-label="Client message"
                aria-invalid={Boolean(error)}
                rows={5}
                className="mt-4 min-h-[128px] w-full resize-y rounded-xl border border-[#E6DFCC] bg-white/90 px-4 py-3.5 text-[15px] leading-relaxed text-ink outline-none transition placeholder:text-muted-soft focus:border-forest focus:ring-2 focus:ring-forest/15 disabled:opacity-70"
              />
              <p className="mt-2 text-xs text-muted-soft">e.g. I need a modern e-commerce website with product pages and checkout.</p>
              {error && <p className="mt-2 text-sm font-medium text-bad" role="alert">{error}</p>}
              <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
                <span className={cn('text-xs', text.length > MAX_CHARS * 0.95 ? 'font-semibold text-bad' : 'text-muted-soft')}>
                  {text.length.toLocaleString('en-US')} / {MAX_CHARS.toLocaleString('en-US')} characters
                </span>
                <div className="flex flex-wrap items-center gap-2">
                  <Button variant="secondary" size="sm" icon={<LayoutTemplate className="h-3.5 w-3.5" />} onClick={() => navigate('/templates')} disabled={busy}>
                    Create from Template
                  </Button>
                  <Button variant="secondary" size="sm" icon={<Wand2 className="h-3.5 w-3.5" />} onClick={improveText} disabled={busy || text.trim().length < 5}>
                    Improve my text
                  </Button>
                  <Button variant="butter" size="sm" icon={<Zap className="h-3.5 w-3.5" />} onClick={loadExample} disabled={busy}>
                    Try Example
                  </Button>
                </div>
              </div>
              <Button size="lg" className="mt-4 w-full" loading={busy} onClick={() => void analyse()} iconRight={<ArrowRight className="h-4 w-4" />}>
                {busy ? STAGES[stage] : 'Post New Brief / Analyse Request'}
              </Button>
              {busy && (
                <div className="mt-4 animate-pulse space-y-2.5 rounded-xl border border-[#E6DFCC] bg-white/75 p-4" aria-label="Analyzing brief skeleton">
                  <div className="h-3 w-1/3 rounded bg-sand-deep" />
                  <div className="h-2.5 w-full rounded bg-sage" />
                  <div className="h-2.5 w-4/5 rounded bg-sage" />
                </div>
              )}
            </Card>

            <section aria-labelledby="glance">
              <h2 id="glance" className="mb-3 flex items-center gap-2.5 font-sans text-lg font-bold">
                <BarChart3 className="h-5 w-5 text-muted" />
                Your Analysis at a Glance
              </h2>
              <div className="grid gap-3 sm:grid-cols-3">
                <StatCard status="confirmed" count={totals.confirmed} />
                <StatCard status="unclear" count={totals.unclear} />
                <StatCard status="missing" count={totals.missing} />
              </div>
            </section>

            <section aria-labelledby="recent">
              <div className="mb-3 flex items-center justify-between">
                <h2 id="recent" className="flex items-center gap-2.5 font-sans text-lg font-bold">
                  <Clock className="h-5 w-5 text-muted" />
                  Recent Projects
                </h2>
                <Link to="/projects" className="inline-flex items-center gap-1 text-sm font-medium text-ink hover:text-forest">
                  View All <ArrowRight className="h-3.5 w-3.5" />
                </Link>
              </div>
              {recent.length === 0 ? (
                <Card className="px-5 py-8 text-center text-sm text-muted">{briefs.loading ? 'Loading your projects…' : 'Your analysed briefs will show up here.'}</Card>
              ) : (
                <div className="space-y-2.5">
                  {recent.map((b) => {
                    const pill = STATUS_PILL[b.status];
                    return (
                      <Link key={b.id} to={`/brief/${b.id}`} className="group flex items-center gap-4 rounded-2xl border border-line bg-white/70 px-4 py-3.5 shadow-soft transition-colors hover:border-forest/40">
                        <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-sage text-muted">
                          <FileText className="h-4 w-4" />
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="flex items-center gap-2">
                            <span className="truncate text-sm font-semibold text-ink">{b.title}</span>
                            {b.is_demo && <Pill tone="neutral">Demo data</Pill>}
                          </span>
                          <span className="block text-xs text-muted-soft">{formatWhen(b.created_at)}</span>
                        </span>
                        <Pill tone={pill.tone} className="!px-3 !py-1 !text-xs">{pill.label}</Pill>
                        <ChevronRight className="h-4 w-4 text-muted-soft transition-transform group-hover:translate-x-0.5" />
                      </Link>
                    );
                  })}
                </div>
              )}
            </section>
          </div>

          <aside className="space-y-5">
            <Card tone="sage" className="overflow-hidden p-5">
              <div className="flex items-center gap-2.5 text-[15px] font-semibold">
                <PlayCircle className="h-6 w-6 fill-forest text-white" />
                How It Works?
              </div>
              <button onClick={() => setDemoOpen(true)} className="mt-3 rounded-full border border-line bg-white px-4 py-1.5 text-xs font-semibold text-ink shadow-sm hover:border-forest/40">
                Watch Demo (1 min)
              </button>
              <DemoArt className="-mx-2 mt-2 w-[calc(100%+16px)]" />
            </Card>

            <Card className="p-5">
              <h3 className="font-sans text-base font-bold">Key Benefits</h3>
              <ul className="mt-3 space-y-3 text-sm text-ink">
                {['Identify missing details', 'Spot vague terms', 'Get a structured brief'].map((b, i) => (
                  <li key={b} className="flex items-center gap-3">
                    <CheckCircle2 className={cn('h-[18px] w-[18px]', i === 2 ? 'text-[#7FB38F]' : 'text-ok')} />
                    {b}
                  </li>
                ))}
              </ul>
            </Card>

            <Card tone="forest" className="relative overflow-hidden p-6">
              <SprigArt className="absolute -bottom-3 -right-2 h-28 w-24 opacity-35" />
              <h3 className="font-sans text-lg font-bold">Build with confidence.</h3>
              <p className="mt-2 text-sm leading-snug text-white/80">
                Let BriefReady
                <br />
                handle the rest.
              </p>
              <button
                onClick={loadExample}
                className="relative mt-5 inline-flex items-center gap-2 rounded-xl bg-white px-4 py-2 text-sm font-semibold text-forest transition-colors hover:bg-canvas"
              >
                Try it now <ArrowRight className="h-4 w-4" />
              </button>
            </Card>
          </aside>
        </div>
      </div>
      <HowItWorksModal open={demoOpen} onClose={() => setDemoOpen(false)} />
    </div>
  );
}
