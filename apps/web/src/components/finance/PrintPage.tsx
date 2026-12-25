import './finance.css';
import { Link, useCanGoBack, useRouter, type LinkProps } from '@tanstack/react-router';
import { ArrowLeft, Printer } from 'lucide-react';
import { useEffect, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';

const backClass = 'text-button inline-flex items-center gap-1 text-[13px]';

/** Tela de um documento para imprimir: a barra some no papel, e só a folha (`.print-sheet`) sai. */
export function PrintPage({ title, margin, back, backLabel, ready, actions, notice, children }: {
  /** Nome sugerido para o arquivo ao salvar em PDF. */
  title?: string;
  /** Margem do papel. Zero tira o endereço da página que o navegador imprime; o respiro fica na folha. */
  margin: string;
  back: Pick<LinkProps, 'to' | 'search'>; backLabel: string; ready: boolean;
  /** Outras saídas do documento, ao lado de imprimir. */
  actions?: ReactNode;
  notice?: ReactNode; children: ReactNode;
}) {
  const router = useRouter(), canGoBack = useCanGoBack();
  useEffect(() => {
    if (!title) return;
    const previous = document.title;
    document.title = title;
    return () => { document.title = previous; };
  }, [title]);
  return (
    <div className="mx-auto grid w-full max-w-[820px] gap-4">
      {/* Só enquanto esta tela está aberta: `@page` vale para o documento inteiro, e a página nomeada abre folhas em branco. */}
      <style>{`@page { size: A4; margin: ${margin}; }`}</style>
      <div className="print-hidden flex flex-wrap items-center justify-between gap-3">
        {/* Quem veio da lista volta para a mesma busca; quem abriu pelo endereço, para o começo dela. */}
        {canGoBack
          ? <button type="button" className={backClass} onClick={() => router.history.back()}><ArrowLeft size={14} aria-hidden="true" /> {backLabel}</button>
          : <Link {...back} className={backClass}><ArrowLeft size={14} aria-hidden="true" /> {backLabel}</Link>}
        {(ready || actions) && (
          <div className="flex flex-wrap gap-2">
            {actions}
            {ready && <Button type="button" onClick={() => window.print()}><Printer aria-hidden="true" /> Imprimir ou salvar em PDF</Button>}
          </div>
        )}
      </div>
      {notice && <div className="print-hidden grid gap-3">{notice}</div>}
      {children}
    </div>
  );
}
