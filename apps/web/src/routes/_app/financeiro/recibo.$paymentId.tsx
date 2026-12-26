import { useQuery } from '@tanstack/react-query';
import { createFileRoute, Link } from '@tanstack/react-router';
import type { ReactNode } from 'react';
import { ClinicLogo } from '@/components/ClinicLogo';
import { PrintPage } from '@/components/finance/PrintPage';
import { QueryError } from '@/components/QueryState';
import { ApiError } from '@/lib/api';
import { formatCnpj, formatPhone, missingClinicData } from '@/lib/clinicProfile';
import { formatCpf } from '@/lib/fieldKinds';
import { longDate, paymentMethodText } from '@/lib/finance';
import { currency, offerKinds } from '@/lib/format';
import { usePermissions } from '@/lib/permissions';
import { receiptQuery } from '@/lib/queries';
import type { Receipt } from '@/lib/schemas';

export const Route = createFileRoute('/_app/financeiro/recibo/$paymentId')({ staticData: { access: 'payments' }, component: ReceiptPage });

function ReceiptPage() {
  const { paymentId } = Route.useParams();
  const query = useQuery(receiptQuery(paymentId));
  const receipt = query.data, missing = receipt ? missingClinicData(receipt.clinic) : [];
  const code = query.error instanceof ApiError ? query.error.code : undefined;
  const notFound = query.error instanceof ApiError && query.error.status === 404;
  return (
    <PrintPage margin="0" title={receipt && `Recibo ${receipt.number}`} back={{ to: '/financeiro' }} backLabel="Voltar aos recebimentos" ready={!!receipt && !query.isError} notice={!query.isError && missing.length > 0 && <MissingData fields={missing} />}>
      {query.isPending && <p role="status" className="m-0 text-sm text-foreground-quiet">Montando o recibo…</p>}
      {code === 'PAYMENT_DELETED' && <Unavailable title="Este pagamento foi excluído">Um pagamento excluído não conta como recebido, então não tem recibo. Se o valor foi mesmo pago, registre-o de novo em Recebimentos.</Unavailable>}
      {notFound && <Unavailable title="Pagamento não encontrado">Confira o endereço ou abra o recibo pela lista de pagamentos, em Recebimentos.</Unavailable>}
      {query.isError && code !== 'PAYMENT_DELETED' && !notFound && <section className="panel"><QueryError query={query} /></section>}
      {receipt && !query.isError && <Sheet receipt={receipt} />}
    </PrintPage>
  );
}

const Unavailable = ({ title, children }: { title: string; children: ReactNode }) => (
  <section role="alert" className="panel grid gap-2">
    <h2 className="m-0 font-display text-[17px] font-bold tracking-tight">{title}</h2>
    <p className="m-0 max-w-[60ch] text-sm text-foreground-quiet">{children}</p>
  </section>
);

function MissingData({ fields }: { fields: string[] }) {
  const canManage = usePermissions().can('clinic.manage');
  const text = fields.length === 1 ? fields[0] : `${fields.slice(0, -1).join(', ')} e ${fields.at(-1)}`;
  return (
    <p role="status" className="m-0 rounded-lg border border-solid border-warning-border bg-warning-soft p-3 text-sm text-warning-ink">
      O recibo vai sair sem {text} da clínica.{' '}
      {canManage ? <Link to="/configuracoes" search={{ tab: 'clinic' }} className="font-semibold text-warning-ink underline">Completar os dados da clínica</Link> : 'Peça a um administrador para completar em Configurações.'}
    </p>
  );
}

function Sheet({ receipt: { number, clinic, patient, offer, amountCents, amountInWords, method, installments, date } }: { receipt: Receipt }) {
  // "combo Combo Verão" repete a palavra: o tipo só entra quando o nome não começa por ele. No orçamento, o nome já é a lista de procedimentos.
  const kindName = offerKinds[offer.type].toLowerCase(), kind = offer.type === 'procedure' ? 'atendimento avulso de ' : offer.type === 'quote' || offer.name.toLowerCase().startsWith(kindName) ? '' : `${kindName} `;
  return (
    <article data-sheet="receipt" aria-label={`Recibo ${number}`} className="print-sheet paper grid gap-8 rounded-[14px] border border-solid border-border p-5 shadow-xs sm:p-10">
      <header className="flex flex-wrap items-start justify-between gap-x-8 gap-y-5">
        <div className="grid min-w-0 flex-[1_1_16rem] gap-3">
          {clinic.logoUrl && <ClinicLogo name={clinic.name} src={clinic.logoUrl} className="max-w-[240px] [--logo-height:60px]" />}
          <div className="grid gap-0.5 text-sm">
            <strong className="text-base font-bold">{clinic.name}</strong>
            {clinic.cnpj && <span className="tabular-nums">CNPJ {formatCnpj(clinic.cnpj)}</span>}
            {clinic.address && <span>{clinic.address}</span>}
            {clinic.phone && <span className="tabular-nums">{formatPhone(clinic.phone)}</span>}
          </div>
        </div>
        <div className="grid gap-1 sm:justify-items-end sm:text-right">
          <h2 className="m-0 font-display text-2xl leading-tight font-extrabold tracking-tight">Recibo</h2>
          <span className="text-sm tabular-nums">Nº {number}</span>
        </div>
      </header>
      <p className="m-0 border-0 border-y-2 border-solid border-foreground py-4 font-display text-[clamp(1.75rem,8vw,2.25rem)] leading-none font-extrabold tracking-tight tabular-nums">{currency(amountCents)}</p>
      <p className="m-0 text-base leading-relaxed">
        Recebemos de <strong>{patient.name}</strong>{patient.cpf && <>, CPF <span className="whitespace-nowrap tabular-nums">{formatCpf(patient.cpf)}</span></>}, a quantia de <strong>{currency(amountCents)}</strong> ({amountInWords}), referente a {kind}<strong>{offer.name}</strong>.
      </p>
      <dl className="m-0 grid gap-3 text-sm sm:grid-cols-2">
        <div><dt className="text-foreground-quiet">Forma de pagamento</dt><dd className="m-0 mt-0.5 font-semibold">{paymentMethodText(method, installments)}</dd></div>
        <div><dt className="text-foreground-quiet">Data do pagamento</dt><dd className="m-0 mt-0.5 font-semibold">{longDate(date)}</dd></div>
      </dl>
      <div className="keep-together mt-10 grid w-full max-w-[340px] gap-1 border-0 border-t border-solid border-foreground pt-2 text-sm"><span>{clinic.name}</span></div>
      <footer className="text-xs text-foreground-quiet">Este recibo não é documento fiscal.</footer>
    </article>
  );
}
