import { Check, Copy } from 'lucide-react';
import { useEffect, useState, type ComponentProps } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { copyTextToClipboard } from '@/lib/clipboard';

/** Copia `text` e avisa na tela e no leitor de tela. `failure`: o que fazer quando o navegador não deixa copiar. */
export function CopyButton({ text, label, failure = 'Não copiou sozinho. Selecione o texto e copie.', ...props }: { text: string; label: string; failure?: string } & Omit<ComponentProps<typeof Button>, 'children' | 'onClick' | 'type'>) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 2000);
    return () => window.clearTimeout(timer);
  }, [copied]);
  async function copy() {
    if (await copyTextToClipboard(text)) setCopied(true);
    else toast.info(failure);
  }
  return (
    <Button type="button" variant="outline" onClick={() => { void copy(); }} {...props}>
      {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />} <span aria-live="polite">{copied ? 'Copiado!' : label}</span>
    </Button>
  );
}
