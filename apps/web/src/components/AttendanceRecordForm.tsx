import '@/components/patient/patient.css';
import { Link, useNavigate } from '@tanstack/react-router';
import { useState, type ReactNode } from 'react';
import { AnamnesisAlerts } from '@/components/patient/AnamnesisAlerts';
import { AllergyAlert } from '@/components/patient/PatientProblems';
import { SchemaForm } from '@/components/SchemaForm';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { APPLICATION_MAP_FEATURE, useEntitlements } from '@/lib/entitlements';
import { ApiError } from '@/lib/api';
import { currency } from '@/lib/format';
import { ATTENDANCE_ID_CONFLICT, useCreateAttendance, useCreateStandaloneAttendance } from '@/lib/queries';

/** Uma sessão do acompanhamento, ou um avulso, que gera a própria cobrança com o preço do procedimento. */
type Target = { followupId: string; followupItemId: string } | { procedureId: string; priceCents: number };

// Formulário de registro de um atendimento realizado (procedimento de um acompanhamento ou avulso).
export function AttendanceRecordForm({ patientId, procedureName, schema, target }: { patientId: string; procedureName: string; schema: Record<string, unknown>; target: Target }): ReactNode {
  const navigate = useNavigate();
  const createSession = useCreateAttendance(), createStandalone = useCreateStandaloneAttendance();
  const standalone = 'procedureId' in target ? target : null;
  const { isPending, error } = standalone ? createStandalone : createSession;
  const conflict = error instanceof ApiError && error.code === ATTENDANCE_ID_CONFLICT;
  // Recusa da API (4xx) não gravou nada, e o aviso dela já explica; sem resposta, não dá para saber.
  const uncertain = !!error && !(error instanceof ApiError && error.status < 500);
  const { has } = useEntitlements();
  const [data, setData] = useState<Record<string, unknown>>({});
  const [notes, setNotes] = useState('');
  async function save(answers: Record<string, unknown>) {
    const record = { patientId, data: answers, notes: notes.trim() || null };
    try {
      const { id } = 'procedureId' in target
        ? await createStandalone.mutateAsync({ ...record, procedureId: target.procedureId })
        : await createSession.mutateAsync({ ...target, ...record, appointmentId: null });
      await navigate({ to: '/pacientes/$patientId/atendimentos/$attendanceId', params: { patientId, attendanceId: id } });
    } catch {
      // A falha já aparece no aviso do hook ou abaixo do formulário.
    }
  }
  return (
    <div className="grid max-w-2xl gap-4">
      <AllergyAlert patientId={patientId} />
      <AnamnesisAlerts patientId={patientId} />
      <p className="section-note m-0">{procedureName} · depois de salvar você poderá anexar fotos{has(APPLICATION_MAP_FEATURE) ? ', marcar as aplicações no mapa' : ''} e acompanhar o atendimento.</p>
      <SchemaForm
        schema={schema}
        value={data}
        onChange={setData}
        onSubmit={save}
        actions={(
          <div className="mt-4 grid gap-4">
            <p className="m-0 text-sm text-muted-foreground">{!standalone ? 'Este registro baixa uma sessão do acompanhamento.' : standalone.priceCents > 0 ? `Ao salvar, é criada uma cobrança de ${currency(standalone.priceCents)}, o preço do procedimento hoje. Não usa sessões de acompanhamento.` : 'Este procedimento está sem preço, então nada será cobrado. Não usa sessões de acompanhamento.'} A duração fica definida pelo procedimento ou pelo agendamento.</p>
            <Label className="flex-col items-stretch gap-1.5">
              Observações
              <Textarea value={notes} onChange={(event) => setNotes(event.target.value)} rows={3} />
            </Label>
            {standalone && (conflict || uncertain) && (
              <p role="alert" className="m-0 rounded-lg border border-solid border-warning-border bg-warning-soft p-3 text-sm text-warning-ink">
                {conflict
                  ? <>Uma tentativa anterior de registrar este atendimento já pode ter sido gravada, com outros dados. <Link to="/pacientes/$patientId" params={{ patientId }} target="_blank" className="font-semibold text-warning-ink underline">Confira na ficha do paciente (abre outra aba)</Link>. Se ele já estiver lá, não salve de novo: seriam dois atendimentos e duas cobranças.</>
                  : 'Não deu para confirmar se o atendimento foi gravado. Pode salvar de novo: ele não entra nem é cobrado duas vezes.'}
              </p>
            )}
            <div className="form-page-actions">
              <Button type="button" variant="outline" asChild><Link to="/pacientes/$patientId" params={{ patientId }}>Cancelar</Link></Button>
              <Button type="submit" disabled={isPending}>{standalone && conflict ? 'Registrar outro atendimento' : 'Salvar atendimento'}</Button>
            </div>
          </div>
        )}
      />
    </div>
  );
}
