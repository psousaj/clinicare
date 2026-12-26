import { Download, Pencil } from 'lucide-react';
import type { ReactNode } from 'react';
import { ClinicalNotesNotice } from '@/components/ClinicalNotesNotice';
import { MARITAL_STATUS_LABELS } from '@/components/PatientContractFields';
import { Button } from '@/components/ui/button';
import { ageOn } from '@/lib/civilDate';
import { formatCpf } from '@/lib/fieldKinds';
import { civil, clinicToday } from '@/lib/finance';
import { usePermissions } from '@/lib/permissions';
import type { Patient } from '@/lib/schemas';
import { ArchivePatientSection } from './ArchivePatient';
import { EraseArchivedSection } from './ErasePatient';
import type { PatientTabProps } from './record';

/** Os dados do paciente e o que se faz com o cadastro inteiro. */
export function RecordTab({ patient, readOnly, openDialog }: PatientTabProps) {
  const { can } = usePermissions();
  const born = patient.birthDate?.slice(0, 10), age = ageOn(born, clinicToday());
  return (
    <>
      <section className="panel" aria-labelledby="ficha-cadastro">
        <div className="panel-header">
          <h2 id="ficha-cadastro">Dados cadastrais</h2>
          {!readOnly && <Button type="button" size="sm" variant="outline" onClick={() => openDialog('edit')}><Pencil aria-hidden="true" /> Editar paciente</Button>}
        </div>
        <dl className="patient-data">
          <Item label="Nome completo">{patient.fullName}</Item>
          <Item label="Data de nascimento">{born && `${civil(born)}${age ? ` (${age})` : ''}`}</Item>
          <Item label="Telefone">{patient.phone}</Item>
          <Item label="E-mail">{patient.email}</Item>
          <Item label="CPF">{patient.cpf && formatCpf(patient.cpf)}</Item>
          {can('clinical') && <Item label="Observações" wide>{patient.notes?.trim()}</Item>}
        </dl>
        <ContractData patient={patient} />
        {!can('clinical') && <div className="mt-4"><ClinicalNotesNotice existing /></div>}
      </section>
      {can('patients.export') && (
        <section className="panel" aria-labelledby="ficha-acoes-cadastro">
          <div className="panel-header"><h2 id="ficha-acoes-cadastro">Sobre este cadastro</h2></div>
          <ul className="patient-rows">
            <li>
              <div className="patient-row-main"><strong>Cópia dos dados</strong><small>Um arquivo com tudo o que a clínica guarda, para atender a um pedido do paciente.</small></div>
              <Button type="button" size="sm" variant="outline" onClick={() => openDialog('export')}><Download aria-hidden="true" /> Exportar dados (LGPD)</Button>
            </li>
          </ul>
        </section>
      )}
      {can('patients.remove') && (readOnly ? <EraseArchivedSection patient={patient} /> : <ArchivePatientSection patient={patient} />)}
    </>
  );
}

/** O que só o contrato usa. Sem nada preenchido, uma linha basta. */
function ContractData({ patient: { rg, address, maritalStatus, profession } }: { patient: Patient }) {
  const filled = !!(rg || address || maritalStatus || profession);
  return (
    <div className="mt-5 border-0 border-t border-solid border-border pt-4">
      <h3 className="mt-0 mb-3 text-sm font-semibold">Dados para contratos</h3>
      {filled ? (
        <dl className="patient-data">
          <Item label="RG">{rg}</Item>
          <Item label="Estado civil">{maritalStatus && MARITAL_STATUS_LABELS[maritalStatus]}</Item>
          <Item label="Profissão">{profession}</Item>
          <Item label="Endereço" wide>{address}</Item>
        </dl>
      ) : <p className="m-0 text-sm text-foreground/75">RG, endereço, estado civil e profissão ainda não informados.</p>}
    </div>
  );
}

const Item = ({ label, wide = false, children }: { label: string; wide?: boolean; children: ReactNode }) => (
  <div data-wide={wide || undefined}><dt>{label}</dt><dd>{children || <span className="text-foreground-quiet">Não informado</span>}</dd></div>
);
