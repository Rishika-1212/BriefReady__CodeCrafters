import type { ItemStatus } from '../types';
import { cn, pad2 } from '../lib/utils';
import { STATUS_META, StatusIcon } from './ui/primitives';

const TONES: Record<ItemStatus, string> = {
  confirmed: 'border-[#E0E5D3] bg-sage',
  unclear: 'border-[#F0DFC2] bg-[#FBEFDD]',
  missing: 'border-[#F0D9D3] bg-blush',
};

export function StatCard({ status, count, className }: { status: ItemStatus; count: number; className?: string }) {
  return (
    <div className={cn('flex items-center gap-4 rounded-2xl border px-5 py-4', TONES[status], className)}>
      <StatusIcon status={status} size="lg" />
      <div>
        <div className="font-sans text-[26px] font-bold leading-none text-ink">{pad2(count)}</div>
        <div className="mt-1 text-[13px] font-medium text-muted">{STATUS_META[status].label}</div>
      </div>
    </div>
  );
}
