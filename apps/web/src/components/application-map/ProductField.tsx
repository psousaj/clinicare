import { APPLICATION_LIMITS, applicationProductKey as productKey } from '@clinicare/config/application-map';
import type { KeyboardEvent } from 'react';
import { useId, useState } from 'react';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { unitNames } from './quantity';
import type { ApplicationProduct } from './types';

/** Digitação livre com sugestões da clínica. Escolher uma sugestão também traz a unidade dela. */
export function ProductField({ value, products, error, onChange, onPick }: { value: string; products: ApplicationProduct[]; error?: string; onChange: (value: string) => void; onPick: (product: ApplicationProduct) => void }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  // Com o nome já completo não há o que filtrar: mostra a lista inteira, para trocar de produto sem apagar.
  const typed = products.some(({ name }) => productKey(name) === productKey(value)) ? '' : productKey(value);
  const matches = products.filter(({ name }) => productKey(name).includes(typed));
  const shown = open && matches.length > 0;

  const pick = (product: ApplicationProduct) => { onPick(product); setOpen(false); setActive(-1); };
  function onKeyDown(event: KeyboardEvent) {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (!matches.length) return;
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      setActive(shown ? (active + step + matches.length) % matches.length : step === 1 ? 0 : matches.length - 1);
      setOpen(true);
    } else if (event.key === 'Enter' && shown && matches[active]) {
      event.preventDefault();
      pick(matches[active]);
    } else if (event.key === 'Tab') setOpen(false);
  }

  return (
    <div className="amap-field amap-product">
      <Label htmlFor={`${id}-input`}>Produto</Label>
      <Input
        id={`${id}-input`} role="combobox" autoComplete="off" aria-autocomplete="list" aria-expanded={shown} aria-controls={`${id}-list`} aria-activedescendant={shown && active >= 0 ? `${id}-${active}` : undefined}
        aria-invalid={!!error} aria-describedby={error ? `${id}-error` : undefined} maxLength={APPLICATION_LIMITS.product} value={value}
        placeholder={products.length ? 'Escolha ou digite' : 'Nome do produto'}
        onChange={(event) => { onChange(event.target.value); setActive(-1); setOpen(true); }}
        onClick={() => setOpen(true)} onBlur={() => setOpen(false)} onKeyDown={onKeyDown}
      />
      <ul id={`${id}-list`} role="listbox" aria-label="Produtos da clínica" className="amap-suggestions" hidden={!shown}>
        {matches.map((product, index) => (
          // `mousedown` sem ação padrão: o campo não perde o foco antes do clique.
          <li key={product.id} id={`${id}-${index}`} role="option" aria-selected={index === active} onMouseDown={(event) => event.preventDefault()} onClick={() => pick(product)}>
            <span>{product.name}</span><small>{unitNames[product.unit]}</small>
          </li>
        ))}
      </ul>
      {error && <p id={`${id}-error`} className="amap-error">{error}</p>}
    </div>
  );
}
