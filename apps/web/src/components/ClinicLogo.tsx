import { useState } from 'react';
import { initials } from '@/lib/initials';
import { measurePlate, type LogoPlate } from '@/lib/logoPlate';
import { cn } from '@/lib/utils';

type ClinicLogoProps = {
  name: string;
  /** `logoUrl` da API, ou a prévia local. Sem ela, ou se falhar ao carregar, aparecem as iniciais. */
  src: string | null | undefined;
  /** Só quando o nome da clínica não está escrito ao lado; senão o leitor de tela repetiria o nome. */
  alt?: string;
  /** Ajuste a altura com `--logo-height` (padrão: 44 px, e 34 px nas iniciais). A largura segue a proporção, até a do espaço disponível. */
  className?: string;
};

/** Logo da clínica inteira, sem corte, sobre um fundo em que ela continua legível. */
export function ClinicLogo({ name, src, alt = '', className }: ClinicLogoProps) {
  const [broken, setBroken] = useState<string | null>(null);
  const [measured, setMeasured] = useState<{ src: string; plate: LogoPlate } | null>(null);
  if (!src || broken === src) return <span className={cn('clinic-avatar', className)} {...(alt ? { role: 'img', 'aria-label': alt } : { 'aria-hidden': true })}>{initials(name)}</span>;
  return (
    <span className={cn('clinic-logo', className)} data-plate={measured?.src === src ? measured.plate : undefined}>
      <img src={src} alt={alt} decoding="async" onLoad={(event) => setMeasured({ src, plate: measurePlate(event.currentTarget) })} onError={() => setBroken(src)} />
    </span>
  );
}
