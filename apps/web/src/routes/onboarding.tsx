import { createFileRoute, redirect, useNavigate } from '@tanstack/react-router';
import { useState, type FormEvent } from 'react';
import { AuthField, AuthShell } from '@/components/auth/AuthShell';
import { Button } from '@/components/ui/button';

export const Route = createFileRoute('/onboarding')({
  beforeLoad: async () => {
    const response = await fetch('/api/account/state', { credentials: 'include' });
    if (response.status === 401) throw redirect({ to: '/login' });
    const state = await response.json() as { kind: string };
    if (state.kind !== 'onboarding') throw redirect({ to: '/' });
  },
  component: ClinicOnboardingPage,
});

function ClinicOnboardingPage() {
  const navigate = useNavigate();
  const [fields, setFields] = useState({ name: '', cnpj: '', address: '', phone: '' });
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  async function submit(event: FormEvent) {
    event.preventDefault();
    setSaving(true); setError(null);
    try {
      const response = await fetch('/api/clinics/onboarding', {
        method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' },
        body: JSON.stringify(fields),
      });
      const data = await response.json() as { error?: string };
      if (!response.ok) throw new Error(data.error ?? 'Não foi possível cadastrar a clínica.');
      await navigate({ to: '/' });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Não foi possível cadastrar a clínica.');
    } finally { setSaving(false); }
  }
  return (
    <AuthShell
      step="Etapa 2 de 2 · Sua clínica"
      title="Cadastre sua clínica"
      description="Esses dados identificam a clínica nos seus documentos. Você começa no plano Free."
      headline="Última etapa antes de abrir sua agenda."
    >
      <form onSubmit={submit} className="grid gap-5">
        <AuthField label="Nome da clínica" id="clinic-name" required value={fields.name} onChange={(e) => setFields({ ...fields, name: e.target.value })} />
        <AuthField label="CNPJ" id="clinic-cnpj" required inputMode="numeric" autoComplete="organization" value={fields.cnpj} onChange={(e) => setFields({ ...fields, cnpj: e.target.value })} />
        <AuthField label="Endereço" id="clinic-address" required autoComplete="street-address" value={fields.address} onChange={(e) => setFields({ ...fields, address: e.target.value })} />
        <AuthField label="Telefone" id="clinic-phone" required type="tel" autoComplete="tel" value={fields.phone} onChange={(e) => setFields({ ...fields, phone: e.target.value })} />
        {error && <p role="alert" className="m-0 text-sm text-destructive">{error}</p>}
        <Button type="submit" size="lg" className="h-11 w-full" disabled={saving}>{saving ? 'Salvando…' : 'Começar no Free'}</Button>
      </form>
    </AuthShell>
  );
}
