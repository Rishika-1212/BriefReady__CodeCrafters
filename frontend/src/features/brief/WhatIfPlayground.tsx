import { FlaskConical, RotateCcw } from 'lucide-react';
import { Button, Card, Switch } from '../../components/ui/primitives';
import { TOGGLE_FEATURES, defaultScenario, detectedFeatureKeys, type Scenario } from '../../lib/analysis';
import { cn } from '../../lib/utils';
import type { Brief } from '../../types';

function Delta({ value, unit = '', invert = false }: { value: number; unit?: string; invert?: boolean }) {
  if (value === 0) return <span className="text-muted-soft">no change</span>;
  const good = invert ? value < 0 : value > 0;
  return (
    <span className={cn('font-semibold', good ? 'text-ok' : 'text-bad')}>
      {value > 0 ? '+' : '−'}
      {Math.abs(value)}
      {unit}
    </span>
  );
}

export function WhatIfPlayground({
  brief,
  enabled,
  onChange,
  scenario,
}: {
  brief: Brief;
  enabled: Record<string, boolean>;
  onChange: (next: Record<string, boolean>) => void;
  scenario: Scenario;
}) {
  const detected = detectedFeatureKeys(brief);
  return (
    <Card tone="sand" className="p-5">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 font-sans text-lg font-bold">
            <FlaskConical className="h-5 w-5 text-[#B86A0C]" />
            What-If Scope Playground
          </h2>
          <p className="mt-1 text-[13px] text-muted">Switch features on or off to see how scope and readiness would change. The verified brief is not edited.</p>
        </div>
        {scenario.changed && (
          <Button variant="ghost" size="sm" icon={<RotateCcw className="h-3.5 w-3.5" />} onClick={() => onChange(defaultScenario(brief))}>
            Reset
          </Button>
        )}
      </div>

      <div className="mt-4 grid gap-2.5 sm:grid-cols-2">
        {TOGGLE_FEATURES.map((f) => {
          const on = Boolean(enabled[f.key]);
          const inBrief = detected.has(f.key);
          const sub = inBrief ? (on ? 'In the brief' : 'Removed from scope') : on ? 'Not in the brief · adds open questions' : 'Not in the brief';
          return (
            <div key={f.key} className={cn('flex items-center gap-3 rounded-xl border bg-white/80 px-3.5 py-3 transition-colors', on ? 'border-forest/30' : 'border-line')}>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-semibold">{f.label}</p>
                <p className={cn('truncate text-xs', on !== inBrief ? 'font-medium text-[#B86A0C]' : 'text-muted-soft')}>
                  {sub} · ~{f.effort}d
                </p>
              </div>
              <Switch checked={on} onChange={(v) => onChange({ ...enabled, [f.key]: v })} label={`Include ${f.label}`} />
            </div>
          );
        })}
      </div>

      <dl className="mt-4 grid gap-3 rounded-xl border border-[#E6DAC0] bg-white/70 p-4 text-sm sm:grid-cols-3">
        <div>
          <dt className="text-xs text-muted">Scenario readiness</dt>
          <dd className="mt-0.5 font-display text-2xl font-semibold">
            {scenario.score}%{' '}
            <span className="font-sans text-xs">
              <Delta value={scenario.score - scenario.baselineScore} unit=" pts" />
            </span>
          </dd>
        </div>
        <div>
          <dt className="text-xs text-muted">Estimated build</dt>
          <dd className="mt-0.5 font-display text-2xl font-semibold">
            {scenario.effortDays} days{' '}
            <span className="font-sans text-xs">
              <Delta value={scenario.effortDays - scenario.baselineEffortDays} unit="d" invert />
            </span>
          </dd>
        </div>
        <div>
          <dt className="text-xs text-muted">New open questions</dt>
          <dd className="mt-0.5 font-display text-2xl font-semibold">{scenario.addedQuestions}</dd>
        </div>
      </dl>
    </Card>
  );
}
