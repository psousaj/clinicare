// De onde sai o valor de cada variável do catálogo. Puro: quem gera o contrato lê o banco e entrega `ContractSource`.
import { CONTRACT_VARIABLE_GROUPS } from '@clinicare/config/contract-variables';
import { civilDateOf } from './civil-date';
import { centsInWords } from './money-words';
import type { MaritalStatus } from './patients';

export type ContractSource = {
  /** Dia da geração no fuso da clínica, AAAA-MM-DD. */
  today: string;
  patient: {
    name: string; birthDate: string | null; cpf: string | null; phone: string | null; email: string | null;
    rg: string | null; address: string | null; maritalStatus: MaritalStatus | null; profession: string | null;
  };
  clinic: { name: string; cnpj: string | null; address: string | null; phone: string | null };
  professional: { name: string; registrationType: string; registrationNumber: string; registrationState: string | null };
  followup: {
    offerType: string; offerName: string; priceCents: number;
    eventDate: string | null; validUntil: Date | null; applicationDate: string | null;
  };
  /** `cancelledAt`: item de evento que não será realizado. Continua na lista de nomes, mas não soma sessões. */
  items: Array<{ procedureName: string; comboName?: string | null; sessionsTotal: number; cancelledAt?: Date | null }>;
  /** Só os não excluídos, na ordem em que entraram. */
  payments: Array<{ amountCents: number; method: string; installments: number }>;
  installments: Array<{ position: number; dueOn: string; amountCents: number }>;
};

export type ContractValue = string | string[] | null;

const civil = (value: string | null | undefined) => (value && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value.split('-').reverse().join('/') : null);

const MONTHS = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
export function longDate(value: string) {
  const [year, month, day] = value.split('-').map(Number) as [number, number, number];
  return `${day === 1 ? '1º' : day} de ${MONTHS[month - 1]} de ${year}`;
}

/** Anos completos no dia `today`. */
export function ageOn(birthDate: string | null, today: string) {
  if (!birthDate || birthDate > today) return null;
  const years = Number(today.slice(0, 4)) - Number(birthDate.slice(0, 4));
  return String(today.slice(5) < birthDate.slice(5) ? years - 1 : years);
}

export const formatCpf = (digits: string | null) => digits && digits.replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, '$1.$2.$3-$4');
export const formatCnpj = (digits: string | null) => digits && digits.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5');
/** Com ou sem o código do Brasil; o que não for um número brasileiro sai como foi gravado. */
export function formatPhone(digits: string | null) {
  if (!digits) return null;
  const national = /^55\d{10,11}$/.test(digits) ? digits.slice(2) : digits;
  return national.replace(/^(\d{2})(\d{4,5})(\d{4})$/, '($1) $2-$3');
}

const BRL = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
export const formatMoney = (cents: number) => BRL.format(cents / 100);

/** Redação neutra: o cadastro não guarda o gênero. */
export const MARITAL_STATUS_WORDING: Record<MaritalStatus, string> = {
  single: 'solteiro(a)', married: 'casado(a)', stable_union: 'em união estável', separated: 'separado(a)', divorced: 'divorciado(a)', widowed: 'viúvo(a)',
};

const METHODS: Record<string, string> = { cash: 'dinheiro', pix: 'Pix', credit_card: 'cartão de crédito', debit_card: 'cartão de débito' };
const joined = (parts: string[]) => (parts.length > 1 ? `${parts.slice(0, -1).join(', ')} e ${parts.at(-1)}` : parts[0] ?? null);

// Plano lista cada procedimento. Evento lista a escolha do paciente: procedimento avulso pelo nome e combo escolhido uma única vez pelo nome do pacote.
export function contractedNames(offerType: string, items: Array<{ procedureName: string; comboName?: string | null }>) {
  if (offerType !== 'event') return items.map((item) => item.procedureName);
  return [...new Set(items.map((item) => item.comboName ?? item.procedureName))];
}

const sessions = (count: number) => `${count} ${count === 1 ? 'sessão' : 'sessões'}`;

/** Como `contractedNames`, com as sessões: no evento, o combo aparece uma vez, com as de cada procedimento. */
function namesWithSessions(offerType: string, items: ContractSource['items']) {
  const one = (item: ContractSource['items'][number]) => `${item.procedureName} (${sessions(item.sessionsTotal)})`;
  if (offerType !== 'event') return items.map(one);
  const lines = new Map<string, string[]>();
  for (const item of items) {
    const key = item.comboName ? `combo:${item.comboName}` : `item:${item.procedureName}`;
    lines.set(key, [...(lines.get(key) ?? []), one(item)]);
  }
  return [...lines].map(([key, parts]) => (key.startsWith('combo:') ? `${key.slice(6)}: ${parts.join(', ')}` : parts.join(', ')));
}

const performable = (items: ContractSource['items']) => items.filter((item) => !item.cancelledAt);

const marked = (names: string[]) => names.map((name) => `☒ ${name}`);

// Contrato de evento não tem valor fechado: o preço cresce a cada atendimento (valor realizado do evento).
const fixedPrice = ({ followup }: ContractSource) => (followup.offerType === 'event' ? null : followup.priceCents);
const paidCents = ({ payments }: ContractSource) => payments.reduce((total, payment) => total + payment.amountCents, 0);
const registration = ({ professional }: ContractSource) =>
  `${professional.registrationType} ${professional.registrationNumber}${professional.registrationState ? `/${professional.registrationState}` : ''}`;

type Resolver = (source: ContractSource) => ContractValue;

/** Uma entrada por chave do catálogo. `null` é dado ausente. */
export const CONTRACT_RESOLVERS: Record<string, Resolver> = {
  'paciente.nome': ({ patient }) => patient.name,
  'paciente.cpf': ({ patient }) => formatCpf(patient.cpf),
  'paciente.nascimento': ({ patient }) => civil(patient.birthDate),
  'paciente.idade': ({ patient, today }) => ageOn(patient.birthDate, today),
  'paciente.telefone': ({ patient }) => formatPhone(patient.phone),
  'paciente.email': ({ patient }) => patient.email,
  'paciente.rg': ({ patient }) => patient.rg,
  'paciente.endereco': ({ patient }) => patient.address,
  'paciente.estado_civil': ({ patient }) => (patient.maritalStatus ? MARITAL_STATUS_WORDING[patient.maritalStatus] : null),
  'paciente.profissao': ({ patient }) => patient.profession,
  'clinica.nome': ({ clinic }) => clinic.name,
  'clinica.cnpj': ({ clinic }) => formatCnpj(clinic.cnpj),
  'clinica.endereco': ({ clinic }) => clinic.address,
  'clinica.telefone': ({ clinic }) => formatPhone(clinic.phone),
  'profissional.nome': ({ professional }) => professional.name,
  'profissional.registro': registration,
  'profissional.conselho': ({ professional }) => professional.registrationType,
  'profissional.numero': ({ professional }) => professional.registrationNumber,
  'profissional.uf': ({ professional }) => professional.registrationState,
  'contratacao.nome': ({ followup }) => followup.offerName,
  'contratacao.procedimentos': ({ followup, items }) => marked(contractedNames(followup.offerType, items)),
  'contratacao.procedimentos_com_sessoes': ({ followup, items }) => marked(namesWithSessions(followup.offerType, performable(items))),
  'contratacao.total_de_sessoes': ({ items }) => {
    const kept = performable(items);
    return kept.length ? String(kept.reduce((total, item) => total + item.sessionsTotal, 0)) : null;
  },
  'contratacao.data_do_evento': ({ followup }) => civil(followup.eventDate),
  'contratacao.validade': ({ followup }) => (followup.validUntil ? civil(civilDateOf(followup.validUntil)) : null),
  'valores.total': (source) => { const price = fixedPrice(source); return price === null ? null : formatMoney(price); },
  'valores.total_por_extenso': (source) => { const price = fixedPrice(source); return price === null ? null : centsInWords(price); },
  'valores.valor_pago': (source) => formatMoney(paidCents(source)),
  'valores.saldo': (source) => { const price = fixedPrice(source); return price === null ? null : formatMoney(Math.max(0, price - paidCents(source))); },
  'valores.forma_de_pagamento': ({ payments }) => joined([...new Set(payments.map(({ method, installments }) =>
    `${METHODS[method] ?? method}${installments > 1 ? ` em ${installments}x` : ''}`))]),
  'valores.parcelas': ({ installments }) => [...installments].sort((one, other) => one.position - other.position)
    .map((item) => `${item.position}ª parcela: ${formatMoney(item.amountCents)}, vencimento em ${civil(item.dueOn)}`).join('\n') || null,
  'datas.hoje': ({ today }) => civil(today),
  'datas.hoje_por_extenso': ({ today }) => longDate(today),
  'datas.data_prevista': ({ followup }) => civil(followup.applicationDate),
};

// A chave antiga continua saindo como saía: o CPF, sem pontuação.
const LEGACY_VALUES: Record<string, Resolver> = { 'patient.cpf': ({ patient }) => patient.cpf };

const CANONICAL = new Map(CONTRACT_VARIABLE_GROUPS.flatMap((group) => group.variables)
  .flatMap((variable) => [variable.key, ...(variable.legacyKeys ?? [])].map((key) => [key, variable.key] as const)));

/** Só o que o documento usa, no caminho em que o campo está escrito nele: é o que vira o snapshot cifrado. */
export function resolveContractContext(source: ContractSource, keys: readonly string[]) {
  const context: Record<string, Record<string, ContractValue>> = {};
  for (const key of keys) {
    const resolve = LEGACY_VALUES[key] ?? CONTRACT_RESOLVERS[CANONICAL.get(key)!]!;
    const [group, field] = key.split('.') as [string, string];
    (context[group] ??= {})[field] = resolve(source);
  }
  return context;
}
