import { Link } from '@tanstack/react-router';
import { ArrowLeft, Eye } from 'lucide-react';
import { useState, type FormEvent, type ReactNode } from 'react';
import { toast } from 'sonner';
import { FormPreviewDialog } from '@/components/anamnesis/FormPreviewDialog';
import { SchemaEditor } from '@/components/SchemaEditor';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { anamnesisExtensionsError } from '@clinicare/config/anamnesis-alerts';
import { ApiError } from '@/lib/api';
import { validateFormSchema } from '@/lib/fieldKinds';

type Props = {
  heading: string;
  submitLabel: string;
  initialTitle?: string;
  initialDescription?: string | null;
  initialSchema?: Record<string, unknown>;
  initialValidityMonths?: number;
  notice?: ReactNode;
  actions?: ReactNode;
  saving?: boolean;
  onSave: (data: { title: string; description: string | null; schema: Record<string, unknown>; validityMonths: number }) => Promise<unknown>;
};

const emptySchema: Record<string, unknown> = { type: 'object', properties: {} };

/** Cadastro e edição de um formulário de anamnese: os ajustes no topo, os campos e a prévia do paciente abaixo. */
export function AnamnesisFormPage({ heading, submitLabel, initialTitle = '', initialDescription = '', initialSchema = emptySchema, initialValidityMonths = 12, notice, actions, saving, onSave }: Props) {
  const [title, setTitle] = useState(initialTitle);
  const [description, setDescription] = useState(initialDescription ?? '');
  const [schema, setSchema] = useState(initialSchema);
  const [validity, setValidity] = useState(String(initialValidityMonths));
  const [previewOpen, setPreviewOpen] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    try {
      if (title.trim().length < 2) throw new Error('Informe o nome do formulário.');
      const problem = validateFormSchema(schema) ?? anamnesisExtensionsError(schema);
      if (problem) throw new Error(problem);
      const validityMonths = Number(validity);
      if (!Number.isInteger(validityMonths) || validityMonths < 1) throw new Error('Informe a validade em meses (mínimo 1).');
      await onSave({ title: title.trim(), description: description.trim() || null, schema, validityMonths });
    } catch (error) {
      if (!(error instanceof ApiError)) toast.error((error as Error).message);
    }
  }

  return (
    <form className="grid gap-4" onSubmit={submit} noValidate>
      <section className="panel grid gap-4">
        <div className="panel-header form-page-header">
          <div>
            <Link to="/formularios-anamnese" className="text-button mb-2 inline-flex items-center gap-1"><ArrowLeft size={14} aria-hidden="true" /> Formulários de anamnese</Link>
            <h2>{heading}</h2>
          </div>
          <div className="form-page-actions">
            {actions && <div className="form-page-extra-actions">{actions}</div>}
            <Button type="button" variant="outline" className="lg:hidden" onClick={() => setPreviewOpen(true)}><Eye aria-hidden="true" /> Pré-visualizar</Button>
            <Button type="button" variant="outline" asChild><Link to="/formularios-anamnese">Cancelar</Link></Button>
            <Button type="submit" className="max-sm:col-span-full" disabled={saving}>{submitLabel}</Button>
          </div>
        </div>
        {notice}
        <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_10rem]">
          <Label className="flex-col items-stretch gap-1.5">
            Nome do formulário
            <Input className="h-11" value={title} onChange={(event) => setTitle(event.target.value)} required autoFocus={!initialTitle} placeholder="Ex.: Anamnese facial" />
          </Label>
          <Label className="flex-col items-stretch gap-1.5">
            Validade (meses)
            <Input className="h-11" type="number" inputMode="numeric" min="1" value={validity} onChange={(event) => setValidity(event.target.value)} aria-describedby="validity-hint" />
          </Label>
          <Label className="flex-col items-stretch gap-1.5 sm:col-span-2">
            Descrição para o paciente (opcional)
            <Textarea rows={2} className="min-h-16 [font-family:inherit]" value={description} onChange={(event) => setDescription(event.target.value)} placeholder="Ex.: Vamos conhecer seu histórico de saúde para preparar seu atendimento com segurança." />
          </Label>
        </div>
        <p id="validity-hint" className="m-0 text-[13px] leading-normal text-foreground/75">Enquanto a resposta for válida, o formulário não é pedido de novo ao paciente. O vínculo com procedimentos, combos, planos e eventos é feito na edição de cada oferta.</p>
      </section>
      <SchemaEditor value={schema} onChange={setSchema} anamnesis={{ title, description }} />
      {previewOpen && <FormPreviewDialog title={title} description={description} schema={schema} onClose={() => setPreviewOpen(false)} />}
    </form>
  );
}
