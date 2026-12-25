import { Link } from '@tanstack/react-router';
import { ArrowDown, ArrowUp, Plus, X } from 'lucide-react';
import { useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { SITE_LIMITS, type SiteServiceChoice } from '@/lib/clinicSite';
import { currency } from '@/lib/format';

export type CatalogItem = { id: string; name: string; durationMinutes?: number | null; priceCents: number; active: boolean };
const SHOWN = 8;
const detail = ({ durationMinutes, priceCents }: CatalogItem) => [durationMinutes && `${durationMinutes} min`, priceCents > 0 && currency(priceCents)].filter(Boolean).join(', ');
const plain = (value: string) => value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

/** Procedimentos do catálogo que aparecem no site, na ordem da página. */
export function SiteServices({ value, catalog, error, disabled, onChange }: { value: SiteServiceChoice[]; catalog: CatalogItem[]; error?: string; disabled: boolean; onChange: (value: SiteServiceChoice[]) => void }) {
  const list = useRef<HTMLHeadingElement>(null);
  const [query, setQuery] = useState('');
  const [all, setAll] = useState(false);
  const [status, setStatus] = useState('');
  const byId = new Map(catalog.map((item) => [item.id, item]));
  const chosen = new Set(value.map(({ procedureId }) => procedureId));
  const others = catalog.filter(({ id, active }) => active && !chosen.has(id));
  const found = others.filter(({ name }) => plain(name).includes(plain(query.trim())));
  const shown = all ? found : found.slice(0, SHOWN);
  const full = value.length >= SITE_LIMITS.services;

  // O botão tocado some da lista: o foco fica no título dela, sem rolar a tela.
  function change(next: SiteServiceChoice[], message: string) { onChange(next); setStatus(message); list.current?.focus({ preventScroll: true }); }
  function move(index: number, step: -1 | 1) {
    const next = [...value], [item] = next.splice(index, 1);
    next.splice(index + step, 0, item!);
    onChange(next);
    setStatus(`${byId.get(item!.procedureId)?.name}: posição ${index + step + 1} de ${value.length}.`);
  }

  return (
    <>
      <p className="site-hint">Nome, duração e preço vêm do seu catálogo. Para mudar, abra <Link to="/procedimentos" search={{ aba: 'procedimentos', status: 'ativos' }} className="underline">Procedimentos</Link>.</p>
      <h3 ref={list} tabIndex={-1} className="site-subtitle">No site <span>{value.length} de {SITE_LIMITS.services}</span></h3>
      {error && <p role="alert" className="site-error">{error}</p>}
      {value.length === 0 && <p className="site-hint">Nenhum procedimento escolhido. O site sai sem esta parte.</p>}
      {value.length > 0 && (
        <ol className="site-services">
          {value.map(({ procedureId, showPrice }, index) => {
            const item = byId.get(procedureId), name = item?.name ?? 'Procedimento';
            return (
              <li key={procedureId}>
                <div>
                  <strong>{name}</strong>
                  <p>{item && !item.active ? 'Desativado no catálogo: não aparece no site.' : item && detail(item)}</p>
                  {item && item.active && (item.priceCents > 0
                    ? <Label><Checkbox checked={showPrice} disabled={disabled} aria-label={`Mostrar o preço de ${name}`} onCheckedChange={(checked) => onChange(value.map((service) => service.procedureId === procedureId ? { ...service, showPrice: checked === true } : service))} /> Mostrar preço</Label>
                    : <p>Sem preço no catálogo</p>)}
                </div>
                <div className="site-row-actions">
                  <Button type="button" variant="ghost" size="icon" aria-label={`${name}: mover para cima`} aria-disabled={disabled || !index} onClick={() => { if (!disabled && index) move(index, -1); }}><ArrowUp /></Button>
                  <Button type="button" variant="ghost" size="icon" aria-label={`${name}: mover para baixo`} aria-disabled={disabled || index === value.length - 1} onClick={() => { if (!disabled && index < value.length - 1) move(index, 1); }}><ArrowDown /></Button>
                  <Button type="button" variant="ghost" size="icon" aria-label={`Tirar ${name} do site`} disabled={disabled} onClick={() => change(value.filter((service) => service.procedureId !== procedureId), `${name} sai do site.`)}><X /></Button>
                </div>
              </li>
            );
          })}
        </ol>
      )}
      {others.length > 0 && (
        <>
          <h3 className="site-subtitle">Fora do site <span>{others.length}</span></h3>
          {full && <p className="site-hint">O site mostra até {SITE_LIMITS.services} procedimentos. Tire um para incluir outro.</p>}
          {others.length > SHOWN && <Input type="search" value={query} aria-label="Buscar procedimento fora do site" placeholder="Buscar procedimento" onChange={(event) => setQuery(event.target.value)} />}
          <ul className="site-services" data-out>
            {shown.map((item) => (
              <li key={item.id}>
                <div><strong>{item.name}</strong><p>{detail(item)}</p></div>
                <Button type="button" variant="outline" size="sm" aria-label={`Incluir ${item.name} no site`} disabled={disabled || full} onClick={() => change([...value, { procedureId: item.id, showPrice: false }], `${item.name} entra no site.`)}><Plus /> Incluir</Button>
              </li>
            ))}
          </ul>
          {!found.length && <p className="site-hint">Nenhum procedimento com esse nome.</p>}
          {found.length > shown.length && <Button type="button" variant="ghost" onClick={() => setAll(true)}>Mostrar mais {found.length - shown.length}</Button>}
        </>
      )}
      {!catalog.some(({ active }) => active) && !value.length && <p className="site-hint">O catálogo ainda está vazio. Cadastre um procedimento e ele poderá aparecer aqui.</p>}
      <p className="sr-only" role="status">{status}</p>
    </>
  );
}
