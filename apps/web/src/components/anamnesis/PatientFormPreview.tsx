import { FormIntro, PublicIdentity } from '@/components/anamnesis/FormIntro';
import { SteppedForm, type FormPlace } from '@/components/anamnesis/SteppedForm';
import { visibleSteps } from '@/lib/anamnesisSteps';
import { usePermissions } from '@/lib/permissions';

type Props = {
  title: string;
  description?: string | null;
  schema: Record<string, unknown>;
  answers: Record<string, unknown>;
  onAnswers: (answers: Record<string, unknown>) => void;
  place: FormPlace;
  onPlace: (place: FormPlace) => void;
};

/** O formulário como o paciente vê no celular. Dá para preencher; nada é salvo nem enviado. */
export function PatientFormPreview({ title, description, schema, answers, onAnswers, place, onPlace }: Props) {
  const clinicName = usePermissions().account.data?.tenant.name ?? 'Sua clínica';
  const first = visibleSteps(schema, answers)[0]?.id;
  return (
    <div className="phone-preview" data-form-scroller>
      <section className="anamnesis-card">
        <PublicIdentity branding={{ clinicName, professionalName: null, professionalRegistration: null }} />
        <FormIntro title={title.trim() || 'Formulário sem nome'} description={description?.trim()} brief={place.step === null || (place.step !== '' && place.step !== first)} />
        <SteppedForm embedded schema={schema} answers={answers} onChange={onAnswers} place={place} onPlace={onPlace} />
      </section>
    </div>
  );
}
