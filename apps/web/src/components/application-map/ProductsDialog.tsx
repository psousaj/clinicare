import { APPLICATION_LIMITS } from '@clinicare/config/application-map';
import { useQuery } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { useState } from 'react';
import { Field } from '@/components/Field';
import { QueryError } from '@/components/QueryState';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { applicationProductsQuery, useSaveApplicationProduct } from '@/lib/queries';
import { unitNames } from './quantity';
import type { ApplicationProduct, ApplicationUnit } from './types';

/** Lista de produtos da clínica: incluir, renomear, trocar a unidade, desativar e reativar. */
export function ProductsDialog({ onClose }: { onClose: () => void }) {
  const products = useQuery(applicationProductsQuery);
  const save = useSaveApplicationProduct();
  /** Id do produto em edição, ou `new`. */
  const [editing, setEditing] = useState<string>();
  const submit = (id: string | undefined, values: Pick<ApplicationProduct, 'name' | 'unit'>) => save.mutate({ id, ...values }, { onSuccess: () => setEditing(undefined) });
  const list = [...(products.data ?? [])].sort((a, b) => Number(b.active) - Number(a.active));
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="font-[Manrope] text-xl font-bold tracking-tight">Produtos da clínica</DialogTitle>
          <DialogDescription>Aparecem como sugestão ao marcar um ponto. Mudar um produto aqui não altera os mapas já registrados.</DialogDescription>
        </DialogHeader>
        <QueryError query={products} />
        {products.isPending && <p className="amap-hint" role="status">Carregando os produtos…</p>}
        {products.data && (
          <div className="amap-stack">
            {!list.length && editing !== 'new' && <p className="amap-hint">Nenhum produto na lista ainda.</p>}
            {list.length > 0 && (
              <ul className="amap-products" aria-label="Produtos">
                {list.map((product) => (
                  <li key={product.id} data-inactive={!product.active || undefined}>
                    {editing === product.id
                      ? <ProductForm initial={product} pending={save.isPending} onSubmit={(values) => submit(product.id, values)} onCancel={() => setEditing(undefined)} />
                      : (
                        <>
                          <p><strong>{product.name}</strong> <small>{unitNames[product.unit]}{!product.active && ' · desativado'}</small></p>
                          <Button type="button" variant="ghost" aria-label={`Editar ${product.name}`} onClick={() => setEditing(product.id)}>Editar</Button>
                          <Button type="button" variant="ghost" aria-label={`${product.active ? 'Desativar' : 'Reativar'} ${product.name}`} disabled={save.isPending} onClick={() => save.mutate({ id: product.id, active: !product.active })}>{product.active ? 'Desativar' : 'Reativar'}</Button>
                        </>
                      )}
                  </li>
                ))}
              </ul>
            )}
            {editing === 'new'
              ? <ProductForm pending={save.isPending} onSubmit={(values) => submit(undefined, values)} onCancel={() => setEditing(undefined)} />
              : <Button type="button" variant="outline" className="justify-self-start" onClick={() => setEditing('new')}><Plus /> Incluir produto</Button>}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function ProductForm({ initial, pending, onSubmit, onCancel }: { initial?: ApplicationProduct; pending: boolean; onSubmit: (values: Pick<ApplicationProduct, 'name' | 'unit'>) => void; onCancel: () => void }) {
  const [name, setName] = useState(initial?.name ?? '');
  const [unit, setUnit] = useState<ApplicationUnit>(initial?.unit ?? 'U');
  return (
    <form className="amap-product-form" onSubmit={(event) => { event.preventDefault(); event.stopPropagation(); onSubmit({ name: name.trim().replace(/\s+/g, ' '), unit }); }}>
      <Field label="Nome" autoFocus required pattern=".*\S.*" autoComplete="off" maxLength={APPLICATION_LIMITS.product} value={name} onChange={(event) => setName(event.target.value)} />
      <Field label="Unidade">
        <NativeSelect value={unit} onChange={(event) => setUnit(event.target.value as ApplicationUnit)}>
          {Object.entries(unitNames).map(([value, label]) => <NativeSelectOption key={value} value={value}>{label}</NativeSelectOption>)}
        </NativeSelect>
      </Field>
      <div>
        <Button type="button" variant="outline" onClick={onCancel}>Cancelar</Button>
        <Button type="submit" disabled={pending}>Salvar produto</Button>
      </div>
    </form>
  );
}
