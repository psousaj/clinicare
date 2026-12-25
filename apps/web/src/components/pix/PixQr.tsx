import { useId, useMemo } from 'react';
import { encode } from 'uqr';
import { CopyButton } from '@/components/CopyButton';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';

/** Margem branca que os leitores exigem em volta do código, em módulos. */
const QUIET_ZONE = 4;

/** Desenha o QR no próprio navegador: o conteúdo não passa por nenhum serviço externo. */
function qrPath(payload: string) {
  const { data, size } = encode(payload, { ecc: 'M', border: QUIET_ZONE });
  let path = '';
  data.forEach((row, y) => {
    for (let x = 0; x < size; x++) {
      if (!row[x]) continue;
      const start = x;
      while (x + 1 < size && row[x + 1]) x++;
      path += `M${start} ${y}h${x - start + 1}v1H${start}z`;
    }
  });
  return { path, size };
}

/** QR do Pix e o mesmo conteúdo em texto (copia e cola), que é a alternativa para quem não consegue ler a imagem. */
export function PixQr({ payload, label }: { payload: string; label: string }) {
  const { path, size } = useMemo(() => qrPath(payload), [payload]);
  const id = useId();
  return (
    <div className="grid min-w-0 justify-items-center gap-3">
      <svg role="img" aria-label={`${label}. O mesmo código está em texto logo abaixo.`} viewBox={`0 0 ${size} ${size}`} shapeRendering="crispEdges" className="h-auto w-full max-w-[260px] rounded-lg border border-border bg-white">
        <path fill="#000" d={path} />
      </svg>
      <div className="grid w-full gap-1.5">
        <Label htmlFor={id}>Pix copia e cola</Label>
        <Textarea id={id} readOnly rows={3} value={payload} onFocus={(event) => event.target.select()} className="max-h-24 text-xs break-all md:text-xs" />
        <CopyButton text={payload} label="Copiar código Pix" />
      </div>
    </div>
  );
}
