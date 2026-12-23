import { useState } from 'react';
import { initials } from '@/lib/initials';
import { cn } from '@/lib/utils';

/** Foto redonda da pessoa, sempre ao lado do nome (por isso é decorativa). Sem foto, ou se ela falhar, as iniciais. Tamanho em `--avatar-size` (padrão 34 px). */
export function UserAvatar({ name, src, className }: { name: string; src: string | null | undefined; className?: string }) {
  const [broken, setBroken] = useState<string | null>(null);
  return (
    <span className={cn('profile-avatar', className)} aria-hidden="true">
      {src && broken !== src ? <img src={src} alt="" decoding="async" onError={() => setBroken(src)} /> : initials(name)}
    </span>
  );
}
