import { ANAMNESIS_TEMPLATES, type AnamnesisTemplate } from '@clinicare/config/anamnesis-templates';
import { createFileRoute, Link } from '@tanstack/react-router';
import { ArrowLeft, Eye, FilePlus2 } from 'lucide-react';
import { useState } from 'react';
import { FormPreviewDialog } from '@/components/anamnesis/FormPreviewDialog';
import { Button } from '@/components/ui/button';
import { sectionsOf } from '@/lib/anamnesisSteps';
import { count } from '@/lib/finance';
import { alertOf, fieldsOf } from '@/lib/formBuilder';

export const Route = createFileRoute('/_app/formularios-anamnese/modelos')({ staticData: { access: 'anamnesis.write' }, component: ChooseTemplate });

/** Começo de um formulário novo: em branco ou de um modelo pronto. */
function ChooseTemplate() {
  const [preview, setPreview] = useState<AnamnesisTemplate | null>(null);
  return (
    <section className="panel grid gap-5">
      <div>
        <Link to="/formularios-anamnese" className="text-button mb-2 inline-flex items-center gap-1"><ArrowLeft size={14} aria-hidden="true" /> Formulários de anamnese</Link>
        <h2 className="m-0 font-display text-xl font-bold tracking-tight">Como você quer começar?</h2>
        <p className="m-0 mt-1 max-w-2xl text-sm leading-normal text-foreground/75">Os modelos são um ponto de partida: tudo pode ser mudado. <strong className="text-foreground">O profissional responsável precisa revisar as perguntas e os alertas antes de usar com pacientes.</strong></p>
      </div>
      <ul className="m-0 grid list-none gap-0 p-0" aria-label="Opções para começar">
        <li className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 border-0 border-t border-solid border-border py-4">
          <div className="min-w-0 flex-[1_1_20rem]">
            <h3 className="m-0 text-[15px] font-semibold">Em branco</h3>
            <p className="m-0 mt-0.5 text-sm leading-normal text-foreground/75">Monte as perguntas do zero.</p>
          </div>
          <Button variant="outline" className="h-11" asChild><Link to="/formularios-anamnese/nova"><FilePlus2 aria-hidden="true" /> Começar em branco</Link></Button>
        </li>
        {ANAMNESIS_TEMPLATES.map((template) => {
          const fields = fieldsOf(template.schema);
          return (
            <li key={template.id} className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 border-0 border-t border-solid border-border py-4">
              <div className="min-w-0 flex-[1_1_20rem]">
                <h3 className="m-0 text-[15px] font-semibold">{template.title}</h3>
                <p className="m-0 mt-0.5 max-w-2xl text-sm leading-normal text-foreground/75">{template.description}</p>
                <p className="m-0 mt-1 text-[13px] leading-normal text-foreground/75">{count(fields.length, 'campo', 'campos')} em {count(sectionsOf(template.schema).length, 'seção', 'seções')}, {count(fields.filter(([, field]) => alertOf(field)).length, 'alerta', 'alertas')} para a equipe, validade de {count(template.validityMonths, 'mês', 'meses')}</p>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button type="button" variant="ghost" className="h-11 bg-transparent text-foreground" onClick={() => setPreview(template)}><Eye aria-hidden="true" /> Ver prévia{' '}<span className="sr-only">de {template.title}</span></Button>
                <UseTemplate template={template} />
              </div>
            </li>
          );
        })}
      </ul>
      {preview && <FormPreviewDialog title={preview.title} schema={preview.schema} onClose={() => setPreview(null)} action={<UseTemplate template={preview} />} />}
    </section>
  );
}

const UseTemplate = ({ template }: { template: AnamnesisTemplate }) => (
  <Button className="h-11" asChild><Link to="/formularios-anamnese/nova" search={{ modelo: template.id }}>Usar modelo{' '}<span className="sr-only">{template.title}</span></Link></Button>
);
