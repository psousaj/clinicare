import '@/components/patient/patient.css';
import type { ClinicIdentification } from '@clinicare/config/legal';
import { useQuery } from '@tanstack/react-query';
import { createFileRoute, Link } from '@tanstack/react-router';
import { z } from 'zod';
import { ClinicLogo } from '@/components/ClinicLogo';
import { Field } from '@/components/Field';
import { PrintPage } from '@/components/finance/PrintPage';
import { usePatientRecord } from '@/components/patient/record';
import { QueryError } from '@/components/QueryState';
import { authorName, authorText, clinicalNotesQuery, type ClinicalNote } from '@/lib/clinical-notes';
import { formatCnpj, formatPhone, missingClinicData } from '@/lib/clinicProfile';
import { formatCpf } from '@/lib/fieldKinds';
import { civil, clinicToday, count } from '@/lib/finance';
import { dateAndTime, shortDate } from '@/lib/format';
import { usePermissions } from '@/lib/permissions';
import { clinicIdentificationQuery } from '@/lib/queries';
import type { Patient } from '@/lib/schemas';

const day = z.iso.date().optional().catch(undefined);
export const Route = createFileRoute('/_app/pacientes/$patientId/prontuario')({
  staticData: { access: 'clinical' },
  validateSearch: z.object({ de: day, ate: day }),
  component: ClinicalNotesPrint,
});

/** A evolução em A4, inteira ou de um período. */
function ClinicalNotesPrint() {
  const { patientId } = Route.useParams();
  const { de, ate } = Route.useSearch();
  const navigate = Route.useNavigate();
  const { can, account } = usePermissions(), tenantId = account.data?.tenant.id;
  const { query: record, patient } = usePatientRecord(patientId);
  const query = useQuery(clinicalNotesQuery(patientId));
  // A identificação pública, e não o cadastro da clínica, que a API só entrega a quem administra: a folha sai igual para todos.
  const clinic = useQuery({ ...clinicIdentificationQuery(tenantId ?? ''), enabled: !!tenantId });
  // O número é o da lista inteira: não muda com o período, e a retificada aponta para o da nova.
  const numbered = (query.data ?? []).map((note, index) => ({ note, number: index + 1 }));
  const inverted = !!de && !!ate && de > ate;
  const shown = numbered.filter(({ note }) => { const date = clinicToday(new Date(note.occurredAt)); return (!de || date >= de) && (!ate || date <= ate); });
  const ready = !!patient && query.isSuccess && shown.length > 0 && !clinic.isPending;
  const setPeriod = (period: { de?: string; ate?: string }) => { void navigate({ search: (current) => ({ ...current, ...period }), replace: true }); };
  const { cnpj = null, address = null, phone = null } = clinic.data ?? {};
  const missing = clinic.data ? missingClinicData({ cnpj, address, phone }) : [];
  return (
    <PrintPage
      margin="14mm" title={patient && `Evolução clínica ${patient.fullName}`} back={{ to: '/pacientes/$patientId', search: { aba: 'prontuario' } }} backLabel="Voltar ao prontuário" ready={ready}
      notice={(
        <>
          <div className="flex flex-wrap items-end gap-3">
            <Field label="De" type="date" max={clinicToday()} value={de ?? ''} onChange={(event) => setPeriod({ de: event.target.value || undefined })} className="min-w-0 flex-[0_1_11rem]" />
            <Field label="Até" type="date" max={clinicToday()} value={ate ?? ''} onChange={(event) => setPeriod({ ate: event.target.value || undefined })} className="min-w-0 flex-[0_1_11rem]" />
            {(de || ate) && <button type="button" className="text-button min-h-9" onClick={() => setPeriod({ de: undefined, ate: undefined })}>Todo o período</button>}
          </div>
          {missing.length > 0 && <p role="status" className="m-0 text-sm text-foreground-quiet">A folha vai sair sem {new Intl.ListFormat('pt-BR').format(missing)} da clínica. {can('clinic.manage') ? <Link to="/configuracoes" search={{ tab: 'clinic' }} className="underline">Completar os dados</Link> : 'Um administrador pode completar em Configurações.'}</p>}
          {clinic.isError && <p role="alert" className="m-0 text-sm text-destructive">Os dados da clínica não carregaram: a folha vai sair só com o nome. <button type="button" className="text-button inline-flex" onClick={() => void clinic.refetch()}>Tentar novamente</button></p>}
        </>
      )}
    >
      {(record.isPending || query.isPending) && <p role="status" className="m-0 text-sm text-foreground-quiet">Montando a folha…</p>}
      {(record.isError || query.isError) && <section className="panel"><QueryError query={record.isError ? record : query} /></section>}
      {query.isSuccess && shown.length === 0 && <section role="status" className="panel"><p className="m-0 text-sm text-foreground-quiet">{inverted ? 'A data inicial vem depois da final.' : numbered.length === 0 ? 'Nenhuma evolução registrada para este paciente.' : 'Nenhuma evolução neste período.'}</p></section>}
      {patient && query.isSuccess && shown.length > 0 && <Sheet patient={patient} clinic={clinic.data} notes={shown} numberOf={new Map(numbered.map(({ note, number }) => [note.id, number]))} period={{ de, ate }} />}
    </PrintPage>
  );
}

/** Texto dentro de um `content` de CSS: fora letra, número e espaço, tudo vai pelo código. */
const cssText = (text: string) => `"${text.replace(/[^\p{L}\p{N} ]/gu, (character) => `\\${character.codePointAt(0)!.toString(16)} `)}"`;

type Numbered = { note: ClinicalNote; number: number };

function periodText({ de, ate }: { de?: string; ate?: string }, notes: Numbered[]) {
  const first = civil(de ?? clinicToday(new Date(notes[0]!.note.occurredAt))), last = civil(ate ?? clinicToday(new Date(notes.at(-1)!.note.occurredAt)));
  return `${first === last ? first : `${first} a ${last}`}${de || ate ? '' : ' (todas as evoluções)'}`;
}

function Sheet({ patient, clinic, notes, numberOf, period }: { patient: Patient; clinic?: ClinicIdentification; notes: Numbered[]; numberOf: ReadonlyMap<string, number>; period: { de?: string; ate?: string } }) {
  const { account } = usePermissions(), tenant = account.data?.tenant;
  const data: Array<[string, string]> = [['Paciente', patient.fullName]];
  if (patient.birthDate) data.push(['Nascimento', civil(patient.birthDate.slice(0, 10))]);
  if (patient.cpf) data.push(['CPF', formatCpf(patient.cpf)]);
  data.push(['Período', periodText(period, notes)]);
  return (
    <article data-sheet="statement" aria-label={`Evolução clínica de ${patient.fullName}`} className="print-sheet paper grid min-w-0 gap-6 rounded-[14px] border border-solid border-border p-4 shadow-xs sm:p-8">
      <header className="flex flex-wrap items-start justify-between gap-x-8 gap-y-4">
        <h2 className="m-0 font-display text-2xl leading-tight font-extrabold tracking-tight">Evolução clínica</h2>
        {tenant && (
          <div className="grid min-w-0 gap-2 text-[13px] sm:max-w-[22rem] sm:justify-items-end sm:text-right">
            {tenant.logoUrl && <ClinicLogo name={tenant.name} src={tenant.logoUrl} className="max-w-[180px] [--logo-height:40px]" />}
            <div className="grid gap-0.5">
              <strong className="text-sm font-bold">{clinic?.name ?? tenant.name}</strong>
              {clinic?.cnpj && <span className="tabular-nums">CNPJ {formatCnpj(clinic.cnpj)}</span>}
              {clinic?.address && <span>{clinic.address}</span>}
              {clinic?.phone && <span className="tabular-nums">{formatPhone(clinic.phone)}</span>}
            </div>
          </div>
        )}
      </header>
      <dl className="keep-together m-0 flex flex-wrap gap-x-10 gap-y-3 border-0 border-y-2 border-solid border-foreground py-4 text-sm">
        {data.map(([label, value]) => <div key={label} className="min-w-0"><dt className="text-foreground-quiet">{label}</dt><dd className="m-0 mt-0.5 font-semibold">{value}</dd></div>)}
      </dl>
      <ol className="patient-printed-notes">
        {notes.map(({ note, number }) => <PrintedNote key={note.id} note={note} number={number} numberOf={numberOf} />)}
      </ol>
      <footer className="keep-together text-xs text-foreground-quiet">
        {count(notes.length, 'evolução', 'evoluções')}, com as retificadas e anuladas identificadas. Impresso em {dateAndTime(new Date().toISOString())}{account.data && ` por ${account.data.user.name}`}.
      </footer>
      {/* Uma folha solta continua dizendo de quem é. O navegador que não imprime margens com texto só não mostra. */}
      <style>{`@page { @bottom-left { content: ${cssText(patient.fullName)}; font: 9pt sans-serif; } @bottom-right { content: "Página " counter(page) " de " counter(pages); font: 9pt sans-serif; } }`}</style>
    </article>
  );
}

function PrintedNote({ note, number, numberOf }: Numbered & { numberOf: ReadonlyMap<string, number> }) {
  const recorded = shortDate(note.createdAt);
  return (
    <li>
      <div className="patient-printed-head">
        <h3>Nº {number} · {dateAndTime(note.occurredAt)}</h3>
        <p>{authorText(note.author)}{!note.author.registration && ' · sem registro profissional cadastrado'}{recorded !== shortDate(note.occurredAt) && ` · registrada em ${recorded}`}</p>
        {note.replacesId && <p>Retifica a nº {numberOf.get(note.replacesId)}.</p>}
        {note.replacedById && <p><strong>RETIFICADA.</strong> Vale a nº {numberOf.get(note.replacedById)}.</p>}
        {note.voided && <p className="whitespace-pre-line"><strong>ANULADA</strong> em {dateAndTime(note.voided.at)} por {authorName(note.voided.by)}. Motivo: {note.voided.reason}</p>}
      </div>
      <p className="patient-clinical-text">{note.content}</p>
    </li>
  );
}
