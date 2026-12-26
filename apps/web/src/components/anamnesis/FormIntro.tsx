import './anamnesis.css';

export type FormBranding = { clinicName: string; professionalName: string | null; professionalRegistration: string | null };

export function PublicIdentity({ branding }: { branding: FormBranding }) {
  return <header className="public-clinic-identity">
    <div className="public-clinic-mark" aria-hidden="true">{branding.clinicName.slice(0, 1).toUpperCase()}</div>
    <div><strong>{branding.clinicName}</strong><span>{branding.professionalName ?? 'Equipe responsável pelo atendimento'}{branding.professionalRegistration ? ` · ${branding.professionalRegistration}` : ''}</span></div>
  </header>;
}

/** Nome e apresentação do formulário. `brief`: quem já passou da primeira parte não precisa reler. */
export function FormIntro({ title, description, brief }: { title: string; description?: string | null; brief?: boolean }) {
  return (
    <div className="anamnesis-intro" data-brief={brief || undefined}>
      <h1>{title}</h1>
      {!brief && <>
        <p>Suas respostas ajudam a equipe da clínica a conhecer seu histórico e preparar seu atendimento com segurança. Elas ficam registradas de forma privada para a equipe responsável. Enquanto você preenche, o que já respondeu fica salvo como rascunho, para continuar depois por este mesmo link.</p>
        {description && <p className="anamnesis-description">{description}</p>}
      </>}
    </div>
  );
}
