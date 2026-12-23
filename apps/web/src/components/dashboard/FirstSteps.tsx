import { Link } from '@tanstack/react-router';
import { ArrowRight, Check } from 'lucide-react';
import { usePermissions } from '@/lib/permissions';

/** Clínica recém-criada: a ordem que faz a agenda funcionar. Some quando as três coisas existem. */
export function FirstSteps({ procedures, patients, appointments }: { procedures: boolean; patients: boolean; appointments: boolean }) {
  const canEditCatalog = usePermissions().can('catalog.write');
  const steps = [
    { done: procedures, title: 'Cadastre um procedimento', detail: canEditCatalog ? 'Nome, duração e preço do que a clínica faz.' : 'Um administrador da clínica faz esta parte.', link: canEditCatalog ? { to: '/procedimentos/novo' } as const : null },
    { done: patients, title: 'Cadastre um paciente', detail: 'O nome basta. O telefone serve para o WhatsApp.', link: { to: '/pacientes/novo' } as const },
    { done: appointments, title: 'Marque o primeiro horário', detail: 'Ele aparece aqui, na agenda do dia.', link: { to: '/agenda' } as const },
  ];
  const current = steps.findIndex(({ done, link }) => !done && link);
  return (
    <section className="today-todo" aria-labelledby="steps-title">
      <h2 id="steps-title" className="today-heading">Comece por aqui</h2>
      <ol>
        {steps.map(({ done, title, detail, link }, index) => {
          const body = <><strong>{done ? <Check role="img" aria-label="Feito" /> : index + 1}</strong><span><b>{title}</b><small>{detail}</small></span></>;
          return (
            <li key={title}>
              {done || !link ? <div className="today-next" data-done={done || undefined}>{body}</div>
                : <Link {...link} className={index === current ? 'today-first' : 'today-next'}>{body}{index === current ? <em>Começar <ArrowRight aria-hidden="true" /></em> : <ArrowRight aria-hidden="true" />}</Link>}
            </li>
          );
        })}
      </ol>
    </section>
  );
}
