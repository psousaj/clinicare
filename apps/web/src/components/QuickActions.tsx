import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { CalendarPlus, ClipboardPlus, Plus } from 'lucide-react';
import { useState } from 'react';
import { AppointmentDialog, NewFollowupDialog } from '@/components/dialogs';
import { Button } from '@/components/ui/button';
import { eventsQuery, followupsQuery, combosQuery, patientsQuery, plansQuery, proceduresQuery } from '@/lib/queries';
import { useEntitlements } from '@/lib/entitlements';
import { usePermissions } from '@/lib/permissions';

// Atalhos da visão geral: cada ação abre seu modal sem sair da página.
export function QuickActions() {
  const { can } = usePermissions();
  // Iniciar acompanhamento aplica contratos e anamneses; as ofertas só servem a esse modal.
  const canStartFollowup = can('clinical'), canSchedule = can('schedule');
  const patients = useQuery({ ...patientsQuery, enabled: canStartFollowup || canSchedule }), procedures = useQuery({ ...proceduresQuery, enabled: canSchedule }), followups = useQuery({ ...followupsQuery, enabled: canSchedule });
  const combos = useQuery({ ...combosQuery, enabled: canStartFollowup }), plans = useQuery({ ...plansQuery, enabled: canStartFollowup });
  const canUseEvents = useEntitlements().has('events');
  const events = useQuery({ ...eventsQuery, enabled: canUseEvents && canStartFollowup });
  const [dialog, setDialog] = useState<'followup' | 'appointment' | null>(null);
  const close = () => setDialog(null);
  return (
    <div className="flex flex-wrap gap-2">
      {canStartFollowup && <Button variant="outline" onClick={() => setDialog('followup')}><ClipboardPlus size={17} /> Novo acompanhamento</Button>}
      {canSchedule && <Button variant="outline" onClick={() => setDialog('appointment')}><CalendarPlus size={17} /> Novo agendamento</Button>}
      {can('patients.write') && <Button asChild><Link to="/pacientes/novo"><Plus size={17} /> Novo paciente</Link></Button>}
      <NewFollowupDialog open={dialog === 'followup'} patients={patients.data ?? []} combos={combos.data ?? []} plans={plans.data ?? []} events={events.data ?? []} onClose={close} />
      <AppointmentDialog open={dialog === 'appointment'} patients={patients.data ?? []} followups={followups.data ?? []} procedures={procedures.data ?? []} onClose={close} />
    </div>
  );
}
