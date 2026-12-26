import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState, type FormEvent } from 'react';
import { FormField, useFieldErrors } from '@/components/FormField';
import { QueryError } from '@/components/QueryState';
import { StatusBadge } from '@/components/StatusBadge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { clinicProfileErrors, formatCnpj, formatPhone, missingClinicData } from '@/lib/clinicProfile';
import { clinicProfileQuery, useSaveClinicProfile } from '@/lib/queries';
import type { ClinicProfile } from '@/lib/schemas';

// Configurações > Dados da clínica. Não depende de plano: o recibo também não.
export function ClinicProfilePanel() {
  const profile = useQuery(clinicProfileQuery);
  const missing = profile.data ? missingClinicData(profile.data).length > 0 : false;
  return (
    <section className="panel grid gap-4" aria-label="Dados da clínica">
      <div className="panel-header mb-0">
        <h2>Dados da clínica</h2>
        {profile.data && <StatusBadge tone={missing ? 'warning' : 'success'}>{missing ? 'Incompletos' : 'Completos'}</StatusBadge>}
      </div>
      <p className="m-0 max-w-[75ch] text-sm text-foreground-quiet">Estes dados aparecem no recibo que você entrega ao paciente. O nome também aparece no painel, nos contratos e nas mensagens.</p>
      <QueryError query={profile} />
      {profile.isPending && <p role="status" className="m-0 text-sm text-foreground-quiet">Carregando os dados da clínica…</p>}
      {profile.data && <ProfileForm profile={profile.data} />}
    </section>
  );
}

function ProfileForm({ profile }: { profile: ClinicProfile }) {
  const save = useSaveClinicProfile(), queryClient = useQueryClient();
  // Só o que a pessoa mexeu; o resto acompanha o servidor.
  const [edits, setEdits] = useState<Partial<Record<'name' | 'cnpj' | 'address' | 'phone', string>>>({});
  const sinceSubmit = useRef<typeof edits>({});
  const values = { name: profile.name, cnpj: formatCnpj(profile.cnpj ?? ''), address: profile.address ?? '', phone: formatPhone(profile.phone ?? ''), ...edits };
  const { form, errors, clear, show } = useFieldErrors(['name', 'cnpj', 'address', 'phone'] as const);
  const set = (field: keyof typeof values, format = (value: string) => value) => (event: { target: { value: string } }) => {
    const value = format(event.target.value);
    sinceSubmit.current[field] = value;
    setEdits((current) => ({ ...current, [field]: value }));
    clear(field);
  };
  function submit(event: FormEvent) {
    event.preventDefault();
    if (save.isPending || show(clinicProfileErrors(values))) return;
    sinceSubmit.current = {};
    save.mutate(values, {
      // A resposta vira a base, e fica o que foi escrito durante o salvamento.
      onSuccess: (saved) => { queryClient.setQueryData(clinicProfileQuery.queryKey, saved); setEdits(sinceSubmit.current); },
    });
  }
  return (
    <form ref={form} noValidate onSubmit={submit} className="grid gap-4 sm:max-w-2xl sm:grid-cols-2">
      <FormField label="Nome da clínica" name="name" error={errors.name} className="sm:col-span-2">{(control) => <Input {...control} value={values.name} maxLength={200} autoComplete="organization" onChange={set('name')} />}</FormField>
      <FormField label="CNPJ" name="cnpj" error={errors.cnpj}>{(control) => <Input {...control} value={values.cnpj} inputMode="numeric" autoComplete="off" placeholder="00.000.000/0000-00" className="tabular-nums" onChange={set('cnpj', formatCnpj)} />}</FormField>
      <FormField label="Telefone" name="phone" error={errors.phone}>{(control) => <Input {...control} value={values.phone} type="tel" autoComplete="tel" placeholder="(00) 00000-0000" className="tabular-nums" onChange={set('phone', formatPhone)} />}</FormField>
      <FormField label="Endereço" name="address" error={errors.address} hint="Rua, número, bairro, cidade e estado." className="sm:col-span-2">{(control) => <Input {...control} value={values.address} maxLength={300} autoComplete="street-address" onChange={set('address')} />}</FormField>
      <div className="sm:col-span-2"><Button type="submit" disabled={save.isPending}>{save.isPending ? 'Salvando…' : 'Salvar dados da clínica'}</Button></div>
    </form>
  );
}
