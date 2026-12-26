import type { LegalDocument, LegalSection } from '@clinicare/config/legal';
import { Link } from '@tanstack/react-router';
import { ChevronDown } from 'lucide-react';
import { useEffect, type ReactNode } from 'react';
import { Brand } from '@/components/Brand';
import { longDate } from '@/lib/civilDate';

const anchor = (heading: string) => heading.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const linkStyle = 'text-primary underline-offset-4 hover:underline';

/** Política de privacidade e termos de uso: texto corrido com índice. Página pública, sem nada que consulte a sessão. */
export function LegalPage({ document: legal, notice }: { document: LegalDocument; notice?: ReactNode }) {
  useEffect(() => {
    const previous = document.title;
    document.title = `${legal.title} · Clínicare`;
    return () => { document.title = previous; };
  }, [legal.title]);
  // O endereço com `#secao` chega antes do texto, que pode esperar a identificação da clínica.
  useEffect(() => {
    if (window.location.hash) document.getElementById(window.location.hash.slice(1))?.scrollIntoView();
  }, []);

  return (
    <LegalFrame>
      <div className="grid gap-8 lg:grid-cols-[232px_minmax(0,1fr)] lg:gap-16">
        <div className="hidden lg:block">
          <nav aria-label="Nesta página" className="sticky top-8 max-h-[calc(100dvh-4rem)] overflow-y-auto">
            <p className="m-0 mb-2 text-sm font-semibold">Nesta página</p>
            <SectionLinks sections={legal.sections} />
          </nav>
        </div>
        <article className="max-w-[68ch] min-w-0 text-base leading-[1.7] break-words text-foreground-soft [&_p]:m-0">
          <h1 className="m-0 font-display text-[30px] leading-tight font-semibold tracking-[-0.02em] text-balance text-foreground sm:text-[36px]">{legal.title}</h1>
          <p className="!mt-2 text-sm text-foreground-quiet">Versão de {longDate(legal.version)}</p>
          <details className="group mt-6 rounded-xl border border-solid border-border bg-card lg:hidden">
            <summary className="flex min-h-12 cursor-pointer list-none items-center justify-between rounded-xl px-4 text-[15px] font-semibold outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 [&::-webkit-details-marker]:hidden">
              Nesta página
              <ChevronDown className="size-4 transition-transform duration-150 group-open:rotate-180 motion-reduce:transition-none" aria-hidden="true" />
            </summary>
            <nav aria-label="Nesta página" className="px-4 pb-3"><SectionLinks sections={legal.sections} /></nav>
          </details>
          {notice}
          <p className="!mt-6">{legal.introduction}</p>
          {legal.sections.map((section) => (
            <section key={section.heading} aria-labelledby={anchor(section.heading)} className="mt-10 grid gap-3">
              <h2 id={anchor(section.heading)} className="m-0 scroll-mt-8 font-display text-xl leading-snug font-semibold tracking-[-0.01em] text-balance text-foreground">{section.heading}</h2>
              <SectionBody section={section} />
            </section>
          ))}
        </article>
      </div>
    </LegalFrame>
  );
}

/** Parágrafos e lista na ordem em que a seção foi escrita: há textos que apresentam a lista e outros que a concluem. */
function SectionBody({ section }: { section: LegalSection }) {
  return Object.keys(section).map((part) => {
    if (part === 'paragraphs') return section.paragraphs?.map((text) => <p key={text}>{text}</p>);
    if (part === 'items') return <ul key={part} className="m-0 grid gap-2 pl-5 marker:text-primary">{section.items?.map((text) => <li key={text}>{text}</li>)}</ul>;
    return null;
  });
}

const SectionLinks = ({ sections }: { sections: LegalSection[] }) => (
  <ul className="m-0 grid list-none p-0">
    {sections.map(({ heading }) => (
      <li key={heading}><a href={`#${anchor(heading)}`} className="flex min-h-11 items-center rounded-md py-1 text-[15px] leading-snug text-foreground-soft no-underline outline-none hover:text-primary hover:underline hover:underline-offset-4 focus-visible:ring-[3px] focus-visible:ring-ring/50 lg:min-h-9 lg:text-sm">{heading}</a></li>
    ))}
  </ul>
);

export function LegalFrame({ children }: { children: ReactNode }) {
  return (
    <div className="min-h-dvh bg-background px-5 py-6 text-foreground sm:px-10">
      <div className="mx-auto max-w-[1040px]">
        <header className="mb-8 flex sm:mb-12"><Brand preload={false} /></header>
        <main>{children}</main>
        <footer className="mt-14 border-0 border-t border-solid border-border pt-6 pb-4 text-sm"><LegalLinks /></footer>
      </div>
    </div>
  );
}

const TermsLink = ({ to, children }: { to: '/termos' | '/privacidade'; children: string }) => <Link to={to} target="_blank" rel="noopener noreferrer" className="font-medium text-primary underline underline-offset-4">{children}</Link>;

/** Acima do botão que cria a conta. Os links abrem em outra aba, para não perder o que já foi preenchido. */
export const SignUpTerms = () => <p className="m-0 text-sm leading-relaxed text-foreground-quiet">Ao criar uma conta, você concorda com os <TermsLink to="/termos">Termos de Uso</TermsLink> e a <TermsLink to="/privacidade">Política de Privacidade</TermsLink>.</p>;

/** Links para os dois textos. `newTab` onde há algo preenchido que não pode se perder. */
export function LegalLinks({ newTab = false }: { newTab?: boolean }) {
  const target = newTab ? { target: '_blank', rel: 'noopener noreferrer' } : {};
  return (
    <nav aria-label="Privacidade e termos" className="flex flex-wrap gap-x-5 gap-y-1">
      <Link to="/privacidade" className={`inline-flex min-h-9 items-center no-underline ${linkStyle}`} {...target}>Política de Privacidade</Link>
      <Link to="/termos" className={`inline-flex min-h-9 items-center no-underline ${linkStyle}`} {...target}>Termos de Uso</Link>
    </nav>
  );
}
