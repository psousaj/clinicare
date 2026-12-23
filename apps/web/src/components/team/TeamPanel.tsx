import { useQuery } from '@tanstack/react-query';
import { Mail, UserPlus, UserRound } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { QueryError } from '@/components/QueryState';
import { StandardPlanNotice } from '@/components/StandardPlanNotice';
import { StatusBadge } from '@/components/StatusBadge';
import { InviteDialog } from '@/components/team/InviteDialog';
import { RoleField } from '@/components/team/RoleField';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { ApiError } from '@/lib/api';
import { useEntitlements } from '@/lib/entitlements';
import { shortDate } from '@/lib/format';
import { roleLabels, type ClinicRole } from '@/lib/permissions';
import { MEMBER_REMOVAL_REFUSALS, teamQuery, useResendInvitation, useRemoveMember, useRevokeInvitation, useUpdateMember } from '@/lib/queries';
import type { InvitationDelivery, TeamInvitation, TeamMember } from '@/lib/schemas';

type OpenDialog =
  | { kind: 'invite' }
  | { kind: 'role' | 'deactivate' | 'reactivate' | 'remove'; member: TeamMember }
  | { kind: 'revoke'; invitation: TeamInvitation };

// Configurações > Equipe. Sem `team.members` no plano, a API ainda aceita desativar e cancelar convite; o resto fica travado.
export function TeamPanel() {
  const team = useQuery(teamQuery);
  const canGrow = useEntitlements().has('team.members');
  const [dialog, setDialog] = useState<OpenDialog | null>(null);
  // O link vive só enquanto o diálogo está aberto.
  const [delivery, setDelivery] = useState<InvitationDelivery | null>(null);
  const update = useUpdateMember(), resend = useResendInvitation(), revoke = useRevokeInvitation(), remove = useRemoveMember();
  const close = () => { setDialog(null); setDelivery(null); remove.reset(); };
  const locked = canGrow ? undefined : 'Exige um plano com equipe.';

  return (
    <div className="grid gap-4">
      <section className="panel grid gap-3" aria-label="Equipe">
        <div className="panel-header">
          <div><div className="section-kicker">EQUIPE</div><h2>Quem entra na clínica</h2></div>
          <Button type="button" disabled={!canGrow} title={locked} onClick={() => setDialog({ kind: 'invite' })}><UserPlus /> Convidar pessoa</Button>
        </div>
        {!canGrow && <StandardPlanNotice feature="team.members" upsell="Equipe com acessos separados está disponível no Standard e no Pró. Sem ela, só o administrador mais antigo entra. Perfis e histórico ficam guardados, e os acessos voltam sozinhos com o plano pago." />}
        <QueryError query={team} />
        {team.isPending && <p className="m-0 text-sm text-muted-foreground" role="status">Carregando equipe…</p>}
        {team.data?.members.map((member) => (
          <div className="procedure-row" key={member.userId}>
            <UserRound size={18} aria-hidden="true" />
            <span className="procedure-info">
              <strong>{member.name}{member.isSelf ? ' (você)' : ''}</strong>
              <small>{roleLabels[member.role]} · {member.email}</small>
            </span>
            <span className="grid justify-items-end gap-1 sm:flex sm:items-center sm:gap-2">
              {!member.emailVerified && <StatusBadge tone="warning">E-mail não confirmado</StatusBadge>}
              {member.active && member.planBlocked
                ? <StatusBadge tone="warning">Sem acesso no plano atual</StatusBadge>
                : <StatusBadge tone={member.active ? 'success' : 'neutral'}>{member.active ? 'Ativo' : 'Desativado'}</StatusBadge>}
            </span>
            {!member.isSelf && (
              <div className="row-actions flex gap-2">
                {member.active && <Button type="button" variant="outline" size="sm" disabled={!canGrow} title={locked} aria-label={`Mudar perfil de ${member.name}`} onClick={() => setDialog({ kind: 'role', member })}>Mudar perfil</Button>}
                {member.active
                  ? <Button type="button" variant="ghost" size="sm" className="text-destructive" aria-label={`Desativar ${member.name}`} onClick={() => setDialog({ kind: 'deactivate', member })}>Desativar</Button>
                  : <Button type="button" variant="outline" size="sm" disabled={!canGrow} title={locked} aria-label={`Reativar ${member.name}`} onClick={() => setDialog({ kind: 'reactivate', member })}>Reativar</Button>}
                {member.removable && <Button type="button" variant="ghost" size="sm" className="text-destructive" aria-label={`Remover ${member.name} da equipe`} onClick={() => setDialog({ kind: 'remove', member })}>Remover da equipe</Button>}
              </div>
            )}
          </div>
        ))}
      </section>

      {team.data && (
        <section className="panel grid gap-3" aria-label="Convites pendentes">
          <div className="panel-header"><div><div className="section-kicker">CONVITES</div><h2>Convites pendentes</h2></div></div>
          {team.data.invitations.length === 0 && <p className="m-0 text-sm text-muted-foreground">Nenhum convite pendente.</p>}
          {team.data.invitations.map((invitation) => (
            <div className="procedure-row" key={invitation.id}>
              <Mail size={18} aria-hidden="true" />
              <span className="procedure-info">
                <strong>{invitation.email}</strong>
                <small>{roleLabels[invitation.role]} · {invitation.expired ? 'venceu' : 'vale até'} {invitation.expired ? 'em ' : ''}{shortDate(invitation.expiresAt)}</small>
              </span>
              {invitation.expired
                ? <StatusBadge tone="danger">Vencido</StatusBadge>
                : <StatusBadge tone={invitation.emailSent ? 'neutral' : 'warning'}>{invitation.emailSent ? 'Aguardando aceite' : 'E-mail não enviado'}</StatusBadge>}
              <div className="row-actions flex gap-2">
                <Button type="button" variant="outline" size="sm" disabled={!canGrow || resend.isPending} title={locked} aria-label={`Reenviar convite de ${invitation.email}`} onClick={() => resend.mutate(invitation.id, { onSuccess: setDelivery })}>Reenviar</Button>
                <Button type="button" variant="ghost" size="sm" className="text-destructive" aria-label={`Cancelar convite de ${invitation.email}`} onClick={() => setDialog({ kind: 'revoke', invitation })}>Cancelar convite</Button>
              </div>
            </div>
          ))}
          {team.data.invitations.length > 0 && <p className="m-0 text-xs text-muted-foreground">Reenviar gera um link novo, com mais 7 dias, e o anterior deixa de valer.</p>}
        </section>
      )}

      <InviteDialog open={dialog?.kind === 'invite' || delivery !== null} delivery={delivery} onDelivered={setDelivery} onClose={close} />
      {dialog?.kind === 'role' && <ChangeRoleDialog member={dialog.member} pending={update.isPending} onClose={close} onConfirm={(role) => update.mutate({ userId: dialog.member.userId, role }, { onSuccess: close })} />}
      {dialog?.kind === 'deactivate' && (
        <ConfirmDialog
          title={`Desativar ${dialog.member.name}?`} confirmLabel="Desativar acesso" pendingLabel="Desativando…" destructive pending={update.isPending} onClose={close}
          onConfirm={() => update.mutate({ userId: dialog.member.userId, active: false }, { onSuccess: close })}
        >
          A pessoa é desconectada agora, em todos os aparelhos, e não consegue mais entrar.{dialog.member.role === 'admin' ? ' Os convites pendentes que ela enviou são cancelados.' : ''} Pacientes, agendamentos e atendimentos dela continuam na clínica, e você pode reativar o acesso depois.
        </ConfirmDialog>
      )}
      {dialog?.kind === 'reactivate' && (
        <ConfirmDialog
          title={`Reativar ${dialog.member.name}?`} confirmLabel="Reativar acesso" pendingLabel="Reativando…" pending={update.isPending} onClose={close}
          onConfirm={() => update.mutate({ userId: dialog.member.userId, active: true }, { onSuccess: close })}
        >
          A pessoa volta a entrar com o mesmo e-mail e senha, com o perfil {roleLabels[dialog.member.role]}.
        </ConfirmDialog>
      )}
      {dialog?.kind === 'remove' && (
        <ConfirmDialog
          title={`Remover ${dialog.member.name} da equipe?`} confirmLabel="Remover da equipe" pendingLabel="Removendo…" destructive pending={remove.isPending} refusal={remove.error instanceof ApiError && MEMBER_REMOVAL_REFUSALS.some((code) => code === (remove.error as ApiError).code) ? remove.error.message : undefined} onClose={close}
          onConfirm={() => remove.mutate({ userId: dialog.member.userId, name: dialog.member.name }, { onSuccess: close, onError: () => { void team.refetch(); } })}
        >
          Use para desfazer um convite aceito com o e-mail errado: a pessoa nunca confirmou {dialog.member.email} e não tem histórico aqui. Ela some da lista e, para voltar, precisa de um novo convite. Desativar é diferente: só bloqueia a entrada, mantém a pessoa na lista e pode ser desfeito a qualquer momento.
        </ConfirmDialog>
      )}
      {dialog?.kind === 'revoke' && (
        <ConfirmDialog
          title="Cancelar este convite?" confirmLabel="Cancelar convite" pendingLabel="Cancelando…" destructive pending={revoke.isPending} onClose={close}
          onConfirm={() => revoke.mutate(dialog.invitation.id, { onSuccess: close })}
        >
          O link enviado para {dialog.invitation.email} deixa de valer. Se precisar, você pode convidar de novo.
        </ConfirmDialog>
      )}
    </div>
  );
}

function ChangeRoleDialog({ member, pending, onClose, onConfirm }: { member: TeamMember; pending: boolean; onClose: () => void; onConfirm: (role: ClinicRole) => void }) {
  const [role, setRole] = useState<ClinicRole>(member.role);
  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="font-[Manrope] text-xl font-bold tracking-tight">Mudar perfil de {member.name}</DialogTitle>
          <DialogDescription>Se o novo perfil perder algum acesso, a pessoa é desconectada e entra de novo já com o perfil novo.</DialogDescription>
        </DialogHeader>
        <RoleField value={role} onChange={setRole} disabled={pending} />
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>Voltar</Button>
          <Button type="button" disabled={pending || role === member.role} onClick={() => onConfirm(role)}>{pending ? 'Salvando…' : 'Salvar perfil'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ConfirmDialog({ title, confirmLabel, pendingLabel, destructive, pending, refusal, onClose, onConfirm, children }: { title: string; confirmLabel: string; pendingLabel: string; destructive?: boolean; pending: boolean; refusal?: string; onClose: () => void; onConfirm: () => void; children: ReactNode }) {
  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle className="font-[Manrope] text-xl font-bold tracking-tight">{title}</DialogTitle>
          <DialogDescription>{children}</DialogDescription>
        </DialogHeader>
        {refusal && <p role="alert" className="m-0 text-sm text-destructive">{refusal}</p>}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>Voltar</Button>
          <Button type="button" variant={destructive ? 'destructive' : 'default'} disabled={pending || !!refusal} onClick={onConfirm}>{pending ? pendingLabel : confirmLabel}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
