import { Link } from '@tanstack/react-router';
import { ArrowLeft, CalendarPlus, ChartNoAxesCombined, ClipboardPlus, Download, FileText, MoreHorizontal, NotebookPen, Pencil, Sparkles } from 'lucide-react';
import { useEffect, useRef, type ReactNode } from 'react';
import { StatusBadge } from '@/components/StatusBadge';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { TabsList, TabsTrigger } from '@/components/ui/tabs';
import { ageOn } from '@/lib/civilDate';
import { useEntitlements } from '@/lib/entitlements';
import { clinicToday } from '@/lib/finance';
import { usePermissions } from '@/lib/permissions';
import type { Patient } from '@/lib/schemas';
import { AnamnesisAlerts } from './AnamnesisAlerts';
import { AllergyAlert } from './PatientProblems';
import { isArchived, type PatientDialog } from './record';

type PatientHeaderProps = { patientId: string; patient: Patient | undefined; tabs: ReadonlyArray<{ id: string; label: string }>; active: string; openDialog: (dialog: PatientDialog) => void };

/** Topo fixo da ficha: quem é, como falar com a pessoa, o que se faz mais e as abas. */
export function PatientHeader({ patientId, patient, tabs, active, openDialog }: PatientHeaderProps) {
  const canSeeClinical = usePermissions().can('clinical'), archived = isArchived(patient);
  // No celular as abas rolam na horizontal: a ativa precisa estar à vista ao abrir por link.
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const row = list.current, tab = row?.querySelector<HTMLElement>('[data-state=active]');
    if (row && tab) row.scrollLeft = tab.offsetLeft - (row.clientWidth - tab.offsetWidth) / 2;
  }, [active, tabs.length]);
  return (
    <>
      <div className="patient-back"><Link to="/pacientes" className="text-button"><ArrowLeft size={14} aria-hidden="true" /> Pacientes</Link></div>
      <header className="patient-header" data-archived={archived || undefined}>
        <div className="patient-identity">
          {patient && <span className="patient-initials" aria-hidden="true">{patient.fullName.slice(0, 2).toUpperCase()}</span>}
          <div className="min-w-0">
            <h1 tabIndex={-1} data-archive-focus>{patient?.fullName ?? 'Paciente'} {archived && <StatusBadge tone="neutral">Arquivado</StatusBadge>}</h1>
            {patient && <Contact patient={patient} />}
          </div>
        </div>
        <div className="patient-actions">
          {!archived && <Button type="button" variant={canSeeClinical ? 'outline' : 'default'} onClick={() => openDialog('appointment')} disabled={!patient}><CalendarPlus aria-hidden="true" /> Agendar</Button>}
          {canSeeClinical && !archived && <Button type="button" onClick={() => openDialog('register')} disabled={!patient}><NotebookPen aria-hidden="true" /> Registrar atendimento</Button>}
          <MoreActions patientId={patientId} disabled={!patient} archived={archived} openDialog={openDialog} />
        </div>
        {patient && <AllergyAlert patientId={patientId} compact />}
        {patient && <AnamnesisAlerts key={patientId} patientId={patientId} compact />}
        {/* O Radix foca a aba por código ao clicar, e o navegador toma isso por teclado: o contorno é só de quem usa as setas. */}
        <TabsList
          ref={list} aria-label="Seções da ficha" className="patient-tabs"
          onPointerDownCapture={(event) => { event.currentTarget.dataset.pointer = ''; }} onKeyDownCapture={(event) => { delete event.currentTarget.dataset.pointer; }}
          onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) delete event.currentTarget.dataset.pointer; }}
        >
          {tabs.map(({ id, label }) => <TabsTrigger key={id} value={id} className="patient-tab-trigger">{label}</TabsTrigger>)}
        </TabsList>
      </header>
    </>
  );
}

function Contact({ patient }: { patient: Patient }) {
  const age = ageOn(patient.birthDate, clinicToday());
  const parts: Array<[string, ReactNode]> = [];
  if (age) parts.push(['age', age]);
  if (patient.phone) parts.push(['phone', <a href={`tel:${patient.phone.replace(/[^\d+]/g, '')}`}>{patient.phone}</a>]);
  if (patient.email) parts.push(['email', <a href={`mailto:${patient.email}`}>{patient.email}</a>]);
  if (!patient.phone && !patient.email) parts.push(['none', 'Sem contato']);
  return <p className="patient-contact">{parts.map(([key, content]) => <span key={key} className={`patient-contact-${key}`}>{content}</span>)}</p>;
}

function MoreActions({ patientId, disabled, archived, openDialog }: { patientId: string; disabled: boolean; archived: boolean; openDialog: (dialog: PatientDialog) => void }) {
  const { can } = usePermissions();
  const { has, isPending, isError } = useEntitlements();
  const canSeeClinical = can('clinical');
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="outline" className="patient-more" disabled={disabled} aria-label="Mais ações"><MoreHorizontal aria-hidden="true" /> <span>Mais</span></Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {canSeeClinical && <>
          {!archived && <DropdownMenuItem onSelect={() => openDialog('standalone')}><Sparkles aria-hidden="true" /> Atendimento avulso</DropdownMenuItem>}
          {!archived && <DropdownMenuItem onSelect={() => openDialog('followup')}><ClipboardPlus aria-hidden="true" /> Novo acompanhamento</DropdownMenuItem>}
          {isPending ? <DropdownMenuItem disabled>Verificando recursos do plano…</DropdownMenuItem>
            : isError ? <DropdownMenuItem disabled>Não foi possível verificar os recursos do plano.</DropdownMenuItem>
              : has('patient.relationship_indicators') ? <DropdownMenuItem asChild><Link className="text-inherit no-underline" to="/pacientes/$patientId/relacionamento" params={{ patientId }}><ChartNoAxesCombined aria-hidden="true" /> Relacionamento</Link></DropdownMenuItem>
                : can('clinic.manage') && <DropdownMenuItem asChild><Link className="text-inherit no-underline" to="/planos-saas"><ChartNoAxesCombined aria-hidden="true" /> Relacionamento · Pró</Link></DropdownMenuItem>}
          {!archived && <DropdownMenuSeparator />}
        </>}
        {can('crm') && !archived && <DropdownMenuItem onSelect={() => openDialog('quote')}><FileText aria-hidden="true" /> Novo orçamento</DropdownMenuItem>}
        {!archived && <DropdownMenuItem onSelect={() => openDialog('edit')}><Pencil aria-hidden="true" /> Editar paciente</DropdownMenuItem>}
        {can('patients.export') && <DropdownMenuItem onSelect={() => openDialog('export')}><Download aria-hidden="true" /> Exportar dados (LGPD)</DropdownMenuItem>}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
