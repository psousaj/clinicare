import { cn } from '@/lib/utils';
import { CLINIC_ROLES, roleDescriptions, roleLabels, type ClinicRole } from '@/lib/permissions';

/** Escolha do perfil com o que cada um pode fazer. Rádios nativos: setas, foco e leitor de tela já funcionam. */
export function RoleField({ value, onChange, disabled }: { value: ClinicRole; onChange: (role: ClinicRole) => void; disabled?: boolean }) {
  return (
    <fieldset disabled={disabled} className="m-0 grid gap-2 border-0 p-0">
      <legend className="mb-1.5 p-0 text-sm font-medium">Perfil de acesso</legend>
      {CLINIC_ROLES.map((role) => (
        <label key={role} className={cn('flex cursor-pointer items-start gap-3 rounded-lg border border-border px-3 py-2.5 transition-colors duration-150 hover:bg-muted/40 has-[:focus-visible]:ring-[3px] has-[:focus-visible]:ring-ring/50', value === role && 'border-primary')}>
          <input type="radio" name="team-role" value={role} checked={value === role} onChange={() => onChange(role)} aria-labelledby={`team-role-${role}`} aria-describedby={`team-role-${role}-hint`} className="mt-1 accent-primary" />
          <span className="grid gap-0.5">
            <strong id={`team-role-${role}`} className="text-sm">{roleLabels[role]}</strong>
            <span id={`team-role-${role}-hint`} className="text-xs text-muted-foreground">{roleDescriptions[role]}{role === 'admin' && ' Se a clínica ficar sem um plano com equipe, só o administrador mais antigo entra.'}</span>
          </span>
        </label>
      ))}
    </fieldset>
  );
}
