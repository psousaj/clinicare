import type { ReactNode } from 'react';
import type { Tone } from '@/lib/format';
import { cn } from '@/lib/utils';

const tones: Record<Tone, string> = {
  neutral: 'bg-accent text-accent-foreground',
  success: 'bg-success-soft text-success-ink',
  warning: 'bg-warning-soft text-warning-ink',
  danger: 'bg-danger-soft text-danger-ink',
};

export function StatusBadge({ tone, icon, children }: { tone: Tone; icon?: ReactNode; children: string }) {
  return <span className={cn('inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold tracking-wide', tones[tone])}>{icon}{children}</span>;
}
