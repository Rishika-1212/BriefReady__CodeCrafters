import { readinessLabel } from '../../lib/analysis';
import { cn } from '../../lib/utils';

const TONE_COLOR = { bad: '#D8453A', warn: '#E58F2A', ok: '#2F8F5B' } as const;
const TONE_TEXT = { bad: 'text-bad', warn: 'text-[#B86A0C]', ok: 'text-ok' } as const;

export function Gauge({ value, className }: { value: number; className?: string }) {
  const v = Math.max(0, Math.min(100, value));
  const { label, tone } = readinessLabel(v);
  return (
    <div className={cn('relative mx-auto w-full max-w-[260px]', className)} role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={v} aria-label="Clarification readiness score">
      <svg viewBox="0 0 200 118" className="w-full">
        <path d="M 20 100 A 80 80 0 0 1 180 100" fill="none" stroke="#E6E3D6" strokeWidth="14" strokeLinecap="round" pathLength={100} />
        <path
          d="M 20 100 A 80 80 0 0 1 180 100"
          fill="none"
          stroke={TONE_COLOR[tone]}
          strokeWidth="14"
          strokeLinecap="round"
          pathLength={100}
          strokeDasharray={`${v} 100`}
          style={{ transition: 'stroke-dasharray .6s ease, stroke .3s' }}
        />
        <text x="14" y="116" fontSize="9" fill="#8A938D">0</text>
        <text x="176" y="116" fontSize="9" fill="#8A938D">100</text>
      </svg>
      <div className="absolute inset-x-0 top-[42%] text-center">
        <div className="font-display text-5xl font-semibold leading-none text-ink">
          {v}
          <span className="ml-0.5 text-2xl text-muted">%</span>
        </div>
        <div className={cn('mt-1.5 text-xs font-semibold', TONE_TEXT[tone])}>{label}</div>
      </div>
    </div>
  );
}
