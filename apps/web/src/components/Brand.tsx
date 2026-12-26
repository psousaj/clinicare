import { Link } from '@tanstack/react-router';
import { Activity } from 'lucide-react';
import { cn } from '@/lib/utils';

/** `preload={false}`: passar o mouse não consulta a sessão (páginas públicas). */
export function Brand({ className, preload }: { className?: string; preload?: false }) {
  return (
    <Link to="/" preload={preload} className={cn('brand px-0 [&>span:last-child]:inline', className)} aria-label="Clínicare">
      <span className="brand-mark"><Activity size={19} /></span>
      <span>clínicare<span className="brand-dot">.</span></span>
    </Link>
  );
}
