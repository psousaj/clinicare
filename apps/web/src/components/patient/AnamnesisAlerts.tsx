import './patient.css';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { ChevronDown, TriangleAlert } from 'lucide-react';
import { useId, useState } from 'react';
import { count } from '@/lib/finance';
import { shortDate } from '@/lib/format';
import { usePermissions } from '@/lib/permissions';
import { anamnesisAlertsQuery } from '@/lib/queries';

/**
 * Respostas da anamnese que a clínica marcou para avisar a equipe. Quem não vê dado clínico não consulta nada. Falha de
 * carga aparece: sem aviso, pareceria que não há alerta. `compact` começa fechado, para o topo fixo da ficha.
 */
export function AnamnesisAlerts({ patientId, compact = false }: { patientId: string; compact?: boolean }) {
  const canSee = usePermissions().can('clinical'), listId = useId();
  const query = useQuery({ ...anamnesisAlertsQuery(patientId), enabled: canSee });
  const [open, setOpen] = useState(!compact);
  const alerts = query.data?.alerts ?? [];
  if (!canSee) return null;
  if (query.isError && !query.data) return <p role="alert" className="patient-allergies"><TriangleAlert aria-hidden="true" /><span>Não foi possível conferir os alertas da anamnese. <button type="button" onClick={() => void query.refetch()}>Tentar novamente</button></span></p>;
  if (alerts.length === 0) return null;
  const names = [...new Set(alerts.map(({ label, title, answer }) => label ?? `${title} ${answer}`))];
  return (
    <section aria-label="Alertas da anamnese" className="patient-alerts">
      <button type="button" aria-expanded={open} aria-controls={open ? listId : undefined} onClick={() => setOpen(!open)}>
        <TriangleAlert aria-hidden="true" />
        <span><strong>{count(alerts.length, 'alerta', 'alertas')} da anamnese{open ? '' : ':'}</strong>{!open && ` ${names.join(', ')}`}</span>
        <ChevronDown aria-hidden="true" />
      </button>
      {open && (
        // Rola sozinha quando é comprida: precisa receber o foco do teclado.
        <ul id={listId} tabIndex={0} aria-label="Respostas que pedem atenção">
          {[...new Set(alerts.map(({ formId }) => formId))].map((formId) => {
            const answers = alerts.filter((alert) => alert.formId === formId), { formTitle, submittedAt } = answers[0]!;
            return (
              <li key={formId}>
                <ul>{answers.map(({ field, title, answer, label }) => <li key={field}>{label && <strong>{label}</strong>}<span>{title} <b>{answer}</b></span></li>)}</ul>
                <Link to="/pacientes/$patientId/anamneses/$formId/respostas" params={{ patientId, formId }}>Ver respostas de {formTitle}, {shortDate(submittedAt)}</Link>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
