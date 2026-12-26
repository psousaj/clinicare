import { ANAMNESIS_TEMPLATES } from '@clinicare/config/anamnesis-templates';
import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { z } from 'zod';
import { AnamnesisFormPage } from '@/components/AnamnesisFormPage';
import { useCreateAnamnesis } from '@/lib/queries';

export const Route = createFileRoute('/_app/formularios-anamnese/nova')({
  staticData: { access: 'anamnesis.write' },
  /** `modelo`: o modelo pronto de onde partir. Sem ele, ou desconhecido, em branco. */
  validateSearch: z.object({ modelo: z.string().optional().catch(undefined) }),
  component: NewAnamnesis,
});

function NewAnamnesis() {
  const { modelo } = Route.useSearch();
  const navigate = useNavigate();
  const create = useCreateAnamnesis();
  const template = ANAMNESIS_TEMPLATES.find(({ id }) => id === modelo);
  return (
    <AnamnesisFormPage
      key={template?.id}
      heading="Novo formulário de anamnese"
      submitLabel="Salvar formulário"
      saving={create.isPending}
      initialTitle={template?.title}
      initialSchema={template?.schema}
      initialValidityMonths={template?.validityMonths}
      // A descrição do modelo é um recado para a equipe; a do formulário é lida pelo paciente e fica por conta da clínica.
      notice={template && (
        <p role="note" className="m-0 max-w-3xl rounded-lg bg-secondary p-3 text-sm leading-normal text-secondary-foreground"><strong>Revise antes de usar.</strong> Este formulário partiu do modelo “{template.title}”. O profissional responsável precisa conferir as perguntas, os textos e os alertas antes de enviar a pacientes.</p>
      )}
      onSave={async (data) => {
        await create.mutateAsync(data);
        await navigate({ to: '/formularios-anamnese' });
      }}
    />
  );
}
