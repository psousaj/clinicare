import { QuoteSection } from '@/components/quotes/QuoteSection';
import type { PatientTabProps } from './record';

/** Os orçamentos do paciente, de todas as oportunidades dele. */
export function QuotesTab({ patientId, patient, readOnly }: PatientTabProps) {
  return <div className="panel"><QuoteSection id="ficha-orcamentos" heading="h2" owner={{ patientId }} person={{ name: patient.fullName, phone: patient.phone }} readOnly={readOnly} /></div>;
}
