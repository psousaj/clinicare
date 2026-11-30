import { Link } from '@tanstack/react-router';
import { Activity } from 'lucide-react';
import { cn } from '@/lib/utils';

export function Brand({ className }: { className?: string }) {
  return (
    <Link to="/" className={cn('brand px-0 [&>span:last-child]:inline', className)} aria-label="Clínicare">
      <span className="brand-mark"><Activity size={19} /></span>
      <span>clínicare<span className="brand-dot">.</span></span>
    </Link>
  );
}
