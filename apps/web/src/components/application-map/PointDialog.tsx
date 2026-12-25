import { APPLICATION_LIMITS, applicationProductKey as productKey } from '@clinicare/config/application-map';
import { useId, useState } from 'react';
import { Field, FormDialog } from '@/components/FormDialog';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Textarea } from '@/components/ui/textarea';
import { ProductField } from './ProductField';
import { amount, normalizeQuantity, quantityError, quantityText, unitNames } from './quantity';
import type { ApplicationPoint, ApplicationProduct, ApplicationUnit } from './types';

export type PointDetails = Pick<ApplicationPoint, 'product' | 'quantity' | 'unit' | 'lot' | 'note'>;
export type Placement = { id: string; label: string };

type PointDialogProps = {
  title: string;
  description: string;
  submitLabel: string;
  initial?: Partial<PointDetails>;
  products: ApplicationProduct[];
  /** Lugares para escolher sem apontar no desenho. O primeiro é o padrão. */
  placements?: Placement[];
  /** Só produto, quantidade e unidade: o que o próximo ponto vai repetir. */
  brief?: boolean;
  /** Guarda na lista da clínica um produto digitado que ainda não está nela. */
  onSaveProduct?: (product: Pick<ApplicationProduct, 'name' | 'unit'>) => void;
  onSubmit: (details: PointDetails, placement: string) => void;
  onClose: () => void;
};

export function PointDialog({ title, description, submitLabel, initial, products, placements, brief, onSaveProduct, onSubmit, onClose }: PointDialogProps) {
  const id = useId();
  const [product, setProduct] = useState(initial?.product ?? '');
  const [quantity, setQuantity] = useState(quantityText(initial?.quantity ?? ''));
  const [unit, setUnit] = useState<ApplicationUnit>(initial?.unit ?? products[0]?.unit ?? 'U');
  const [lot, setLot] = useState(initial?.lot ?? '');
  const [note, setNote] = useState(initial?.note ?? '');
  const [placement, setPlacement] = useState(placements?.[0]?.id ?? '');
  const [checked, setChecked] = useState(false);
  const [keepProduct, setKeepProduct] = useState(false);
  const name = product.trim().replace(/\s+/g, ' ');
  const isNew = !!productKey(name) && !products.some((item) => productKey(item.name) === productKey(name));
  const productError = product.trim() ? null : 'Informe o produto.';
  const amountError = quantityError(quantity);
  const canonical = amountError ? null : normalizeQuantity(quantity);

  function changeProduct(name: string) {
    setProduct(name);
    const known = products.find((item) => productKey(item.name) === productKey(name));
    if (known) setUnit(known.unit);
  }
  function submit() {
    setChecked(true);
    if (productError || !canonical) {
      document.getElementById(productError ? `${id}-product` : `${id}-quantity`)?.querySelector('input')?.focus();
      throw new Error(productError ?? amountError!);
    }
    if (keepProduct && isNew) onSaveProduct?.({ name, unit });
    onSubmit({ product: name, quantity: canonical, unit, ...(lot.trim() && { lot: lot.trim() }), ...(note.trim() && { note: note.trim() }) }, placement);
  }

  return (
    // O `submit` do React sobe pela árvore de componentes, mesmo saindo de um portal: aqui ele para, para não enviar o formulário do atendimento.
    <div className="contents" onSubmit={(event) => event.stopPropagation()}>
      <FormDialog open onOpenChange={(open) => !open && onClose()} title={title} description={description} submitLabel={submitLabel} onSubmit={submit}>
        <div className="amap-form">
          <div id={`${id}-product`}>
            <ProductField value={product} products={products} error={checked && productError ? productError : undefined} onChange={changeProduct} onPick={(item) => { setProduct(item.name); setUnit(item.unit); }} />
          </div>
          <div className="amap-form-row">
            <div id={`${id}-quantity`} className="amap-field">
              <Label htmlFor={`${id}-amount`}>Quantidade</Label>
              <Input id={`${id}-amount`} inputMode="decimal" autoComplete="off" maxLength={12} value={quantity} placeholder="Ex.: 4 ou 0,5" aria-invalid={checked && !!amountError} aria-describedby={`${id}-amount-hint`} onChange={(event) => setQuantity(event.target.value)} />
            </div>
            <Field label="Unidade">
              <NativeSelect value={unit} onChange={(event) => setUnit(event.target.value as ApplicationUnit)}>
                {Object.entries(unitNames).map(([value, label]) => <NativeSelectOption key={value} value={value}>{label}</NativeSelectOption>)}
              </NativeSelect>
            </Field>
            <p id={`${id}-amount-hint`} className={checked && amountError ? 'amap-error' : 'amap-hint'}>{canonical ? `Será registrado ${amount(canonical, unit)}.` : checked || quantity ? amountError : 'Até 3 casas decimais.'}</p>
          </div>
          {onSaveProduct && isNew && (
            <Label className="amap-keep"><Checkbox checked={keepProduct} onCheckedChange={(on) => setKeepProduct(on === true)} /> <span>Salvar “{name}” na lista de produtos da clínica</span></Label>
          )}
          {placements && (
            <Field label="Posição no desenho">
              <NativeSelect value={placement} onChange={(event) => setPlacement(event.target.value)}>
                {placements.map((item) => <NativeSelectOption key={item.id} value={item.id}>{item.label}</NativeSelectOption>)}
              </NativeSelect>
            </Field>
          )}
          {!brief && (
            <>
              <Field label="Lote (opcional)" autoComplete="off" maxLength={APPLICATION_LIMITS.lot} value={lot} onChange={(event) => setLot(event.target.value)} />
              <Field label="Observação (opcional)"><Textarea rows={2} maxLength={APPLICATION_LIMITS.note} value={note} onChange={(event) => setNote(event.target.value)} /></Field>
            </>
          )}
        </div>
      </FormDialog>
    </div>
  );
}
