import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useRef, useState } from 'react';
import { FormField, useFieldErrors } from '@/components/FormField';
import { CrmDialog } from '@/components/crm/CrmDialog';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { ApiError } from '@/lib/api';
import { formatCpf } from '@/lib/fieldKinds';
import { shortDate } from '@/lib/format';
import { convertOpportunity, createPatientRecord, keys, patientsQuery, type ConversionInput } from '@/lib/queries';
import { conversionConflictSchema, type Conversion, type ConversionCandidate, type Opportunity, type Patient } from '@/lib/schemas';

const NO_UNDO = 'Depois de confirmado, o vínculo com o paciente não pode ser desfeito nem trocado.';
const FIELDS = ['fullName', 'phone', 'email', 'cpf', 'birthDate'] as const;
type Values = Record<(typeof FIELDS)[number], string>;
type Step =
  | { kind: 'form' }
  | { kind: 'choice'; candidates: ConversionCandidate[] }
  /** Outra pessoa com o mesmo contato: o cadastro é criado à parte e depois vinculado. */
  | { kind: 'other'; candidates: ConversionCandidate[]; shared: string }
  | { kind: 'inactive'; candidates: ConversionCandidate[] }
  | { kind: 'done'; result: Conversion };

const filled = (values: Values) => Object.fromEntries(Object.entries(values).map(([field, value]) => [field, value.trim()]).filter(([, value]) => value)) as Record<string, string>;
const digits = (value: string | null | undefined) => (value ?? '').replace(/\D/g, '');
const phoneDigits = (value: string | null | undefined) => digits(value).replace(/^55(?=\d{10,11}$)/, '');
const same = (one: string, other: string) => one !== '' && one === other;
const names = (candidates: ConversionCandidate[]) => new Intl.ListFormat('pt-BR').format(candidates.map((candidate) => candidate.fullName));

/** Quais contatos digitados já são de um destes pacientes. A API diz só quem são. */
function sharedFields(values: Values, ownPhone: string | null, records: Patient[]) {
  const phones = [phoneDigits(values.phone), phoneDigits(ownPhone)];
  return {
    phone: records.some((record) => phones.some((phone) => same(phone, phoneDigits(record.phone)))),
    email: records.some((record) => same(values.email.trim().toLowerCase(), record.email?.toLowerCase() ?? '')),
    cpf: records.some((record) => same(digits(values.cpf), digits(record.cpf))),
  };
}
function sharedLabel({ phone, email, cpf }: ReturnType<typeof sharedFields>) {
  const labels = [phone && 'telefone', email && 'e-mail', cpf && 'CPF'].filter((label): label is string => !!label);
  return labels.length ? new Intl.ListFormat('pt-BR').format(labels) : 'contato';
}

export function ConvertDialog({ opportunity, onClose }: { opportunity: Opportunity; onClose: () => void }) {
  const queryClient = useQueryClient();
  const [step, setStep] = useState<Step>({ kind: 'form' });
  const [values, setValues] = useState<Values>({ fullName: opportunity.name, phone: opportunity.phone ?? '', email: '', cpf: '', birthDate: '' });
  const [chosen, setChosen] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Cadastro já criado cujo vínculo falhou: tentar de novo não pode criar outro.
  const createdId = useRef<string | null>(null);
  const [created, setCreated] = useState(false);
  const { form, errors, clear, show } = useFieldErrors(FIELDS);
  const patients = useQuery({ ...patientsQuery, enabled: step.kind === 'choice' || step.kind === 'other' });
  const recordsOf = (candidates: ConversionCandidate[]) => (patients.data ?? []).filter((patient) => candidates.some((candidate) => candidate.id === patient.id));
  const go = (next: Step) => { setError(null); setChosen(null); setStep(next); };

  async function run(action: () => Promise<Conversion>) {
    setPending(true); setError(null);
    try {
      go({ kind: 'done', result: await action() });
      void queryClient.invalidateQueries({ queryKey: keys.opportunities });
      void queryClient.invalidateQueries({ queryKey: keys.patients });
    } catch (failure) {
      const conflict = failure instanceof ApiError && failure.status === 409 ? conversionConflictSchema.safeParse(failure.body) : null;
      if (conflict?.success) go({ kind: conflict.data.code === 'CRM_PATIENT_INACTIVE_MATCH' ? 'inactive' : 'choice', candidates: conflict.data.candidates });
      else {
        // O paciente escolhido pode ter sido desativado, ou outra pessoa pode ter convertido antes: a lista na tela ficou velha.
        if (failure instanceof ApiError && failure.status === 409) void queryClient.invalidateQueries({ queryKey: keys.opportunities });
        setError((failure as Error).message);
      }
    } finally { setPending(false); }
  }
  const convert = (body: ConversionInput) => run(() => convertOpportunity(opportunity.id, body));

  function nameMissing() {
    return show({ fullName: values.fullName.trim().length < 2 ? 'O nome completo é obrigatório.' : undefined, phone: step.kind === 'form' && opportunity.phone && !values.phone.trim() ? 'Este é o telefone da oportunidade. Para cadastrar sem ele, apague-o antes em Editar.' : undefined });
  }
  function submitOther() {
    if (nameMissing()) return;
    void run(async () => {
      try {
        createdId.current ??= (await createPatientRecord(filled(values))).id;
      } catch (failure) {
        throw failure instanceof ApiError && failure.status === 409 ? new Error('O telefone, o e-mail ou o CPF já é de outro paciente. Troque ou deixe em branco.') : failure;
      }
      setCreated(true);
      void queryClient.invalidateQueries({ queryKey: keys.patients });
      try {
        return await convertOpportunity(opportunity.id, { patientId: createdId.current });
      } catch (failure) {
        throw new Error(`O cadastro foi criado, mas ainda não está vinculado à oportunidade. ${(failure as Error).message}`);
      }
    });
  }

  const fields = (
    <fieldset disabled={created} className="m-0 grid min-w-0 gap-4 border-0 p-0 sm:grid-cols-2">
      {([['fullName', 'Nome completo', 'text'], ['phone', 'Telefone', 'tel'], ['email', 'E-mail (opcional)', 'email'], ['cpf', 'CPF (opcional)', 'text'], ['birthDate', 'Nascimento (opcional)', 'date']] as const).map(([field, label, type]) => (
        <FormField key={field} label={field === 'phone' && !(step.kind === 'form' && opportunity.phone) ? 'Telefone (opcional)' : label} name={field} error={errors[field]} className={field === 'fullName' ? 'sm:col-span-2' : undefined}>
          {(control) => <Input {...control} type={type} autoComplete="off" inputMode={field === 'cpf' ? 'numeric' : undefined} value={values[field]} onChange={(event) => { const { value } = event.target; setValues((current) => ({ ...current, [field]: field === 'cpf' ? formatCpf(value) : value })); clear(field); }} />}
        </FormField>
      ))}
    </fieldset>
  );
  const warning = <p role="note" className="m-0 text-sm font-medium">{NO_UNDO}</p>;

  if (step.kind === 'done') {
    const { outcome, patient } = step.result;
    return (
      <Dialog open onOpenChange={(open) => !open && onClose()}>
        <DialogContent>
          <DialogHeader className="text-left">
            <DialogTitle className="pr-6 font-display text-xl leading-tight font-bold tracking-tight wrap-anywhere">{created || outcome === 'created' ? `${patient.fullName} agora é paciente` : outcome === 'linked' ? `Vinculada a ${patient.fullName}` : `Já estava vinculada a ${patient.fullName}`}</DialogTitle>
            <DialogDescription className="leading-relaxed text-foreground-quiet" role="status">
              {created || outcome === 'created' ? 'O cadastro foi criado e vinculado à oportunidade.' : outcome === 'linked' ? 'Usamos o cadastro que já existia, sem criar outro.' : 'Alguém já tinha feito o vínculo, então nada mudou.'}
              {' '}A etapa no quadro continua a mesma.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>Voltar ao quadro</Button>
            <Button asChild><Link to="/pacientes/$patientId" params={{ patientId: patient.id }}>Abrir a ficha</Link></Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    );
  }

  if (step.kind === 'choice') {
    const { candidates } = step, only = candidates.length === 1 ? candidates[0]! : null;
    const records = recordsOf(candidates), shared = sharedFields(values, opportunity.phone, records), label = sharedLabel(shared);
    const another = () => {
      setValues((current) => ({ ...current, phone: shared.phone || !records.length ? '' : current.phone, email: shared.email ? '' : current.email, cpf: shared.cpf ? '' : current.cpf }));
      go({ kind: 'other', candidates, shared: label });
    };
    return (
      <CrmDialog
        title={only ? `Este ${label} é de ${only.fullName}. É a mesma pessoa?` : 'Qual destes pacientes é?'}
        description={only ? `Na oportunidade, o nome é ${opportunity.name}. Parentes costumam dividir o telefone, então confira antes de vincular.` : `Mais de um paciente tem os contatos de ${opportunity.name}.`}
        submitLabel={only ? 'É a mesma pessoa' : 'Vincular a este paciente'} pendingLabel="Vinculando…" pending={pending} error={error}
        cancelLabel={only ? 'É outra pessoa' : 'Nenhum deles'} onCancel={another} onClose={onClose}
        onSubmit={() => { const patientId = only?.id ?? chosen; if (patientId) void convert({ patientId }); else setError('Escolha um paciente.'); }}
      >
        {!only && (
          <fieldset className="crm-options">
            <legend className="sr-only">Pacientes com estes contatos</legend>
            {candidates.map((candidate) => {
              const record = records.find((item) => item.id === candidate.id);
              const facts = record && [record.phone, record.email, record.birthDate && `nascimento ${shortDate(`${record.birthDate}T12:00:00`)}`].filter(Boolean).join(', ');
              return (
                <label key={candidate.id} className="crm-option">
                  <input type="radio" name="patient" checked={chosen === candidate.id} onChange={() => { setChosen(candidate.id); setError(null); }} />
                  <span>{candidate.fullName}{facts && <small>{facts}</small>}</span>
                </label>
              );
            })}
          </fieldset>
        )}
        {warning}
      </CrmDialog>
    );
  }

  if (step.kind === 'other') return (
    <CrmDialog
      title="Cadastrar outra pessoa"
      description={`O ${step.shared} já está no cadastro de ${names(step.candidates)}, e dois pacientes não podem ter o mesmo. Informe outro ou deixe em branco.`}
      submitLabel={created ? 'Tentar vincular de novo' : 'Cadastrar e vincular'} pending={pending} error={error} form={form} onSubmit={submitOther} onClose={onClose}
      {...(created ? {} : { cancelLabel: 'Voltar', onCancel: () => go({ kind: 'choice', candidates: step.candidates }) })}
    >{fields}{warning}</CrmDialog>
  );

  if (step.kind === 'inactive') return (
    <CrmDialog
      title="Há um cadastro desativado com este contato"
      description={`${names(step.candidates)}: cadastro desativado não pode receber a oportunidade. Você pode criar um cadastro novo para ${values.fullName.trim()}, com o mesmo contato.`}
      submitLabel="Criar cadastro novo" pendingLabel="Criando…" pending={pending} error={error} cancelLabel="Voltar" onCancel={() => go({ kind: 'form' })} onClose={onClose}
      onSubmit={() => void convert({ createNew: true, patient: filled(values) })}
    >{warning}</CrmDialog>
  );

  return (
    <CrmDialog
      title={`Tornar ${opportunity.name} paciente`}
      description="Se já houver um paciente com o mesmo contato e o mesmo nome, usamos o cadastro dele. Se não houver, criamos um com estes dados."
      submitLabel="Tornar paciente" pendingLabel="Procurando cadastro…" pending={pending} error={error} form={form} onClose={onClose}
      onSubmit={() => { if (!nameMissing()) void convert({ patient: filled(values) }); }}
    >{fields}{warning}</CrmDialog>
  );
}
