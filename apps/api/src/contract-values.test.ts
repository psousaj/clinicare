import { describe, expect, it } from 'bun:test';
import { CONTRACT_VARIABLE_KEYS, inspectContractTemplate } from '@clinicare/config/contract-template';
import { CONTRACT_VARIABLE_GROUPS } from '@clinicare/config/contract-variables';
import { MISSING_VALUES } from './contract-materialization';
import { ageOn, CONTRACT_RESOLVERS, formatPhone, longDate, resolveContractContext, type ContractSource } from './contract-values';

const catalog = CONTRACT_VARIABLE_GROUPS.flatMap((group) => group.variables.map((variable) => ({ ...variable, group: group.id })));
const legacy = catalog.flatMap((variable) => variable.legacyKeys ?? []);
// O Intl separa o "R$" do número com um espaço que não quebra.
const plain = (value: unknown) => (Array.isArray(value) ? value.join(' ') : String(value)).replaceAll('\u00a0', ' ');

// Os dados que produzem os exemplos do catálogo.
const source: ContractSource = {
  today: '2026-12-26',
  patient: {
    name: 'Maria Souza Lima', birthDate: '1990-04-05', cpf: '52998224725', phone: '85988887777', email: 'maria.souza@exemplo.com',
    rg: '2001002003-4 SSP/CE', address: 'Rua das Flores, 120, Centro, Fortaleza/CE', maritalStatus: 'single', profession: 'Professora',
  },
  clinic: { name: 'Clínica Bela Pele', cnpj: '11222333000181', address: 'Av. Santos Dumont, 1500, sala 3, Fortaleza/CE', phone: '8532221100' },
  professional: { name: 'Dra. Ana Ribeiro', registrationType: 'CREFITO', registrationNumber: '12345', registrationState: 'CE' },
  followup: { offerType: 'plan', offerName: 'Plano Rejuvenescer', priceCents: 150_000, eventDate: '2027-03-15', validUntil: new Date('2027-06-30T15:00:00Z'), applicationDate: '2027-01-15' },
  items: [{ procedureName: 'Laser', sessionsTotal: 3 }, { procedureName: 'Peeling', sessionsTotal: 1 }],
  payments: [{ amountCents: 20_000, method: 'pix', installments: 1 }, { amountCents: 30_000, method: 'credit_card', installments: 3 }],
  installments: [{ position: 1, dueOn: '2027-01-10', amountCents: 50_000 }],
};
const all = (data: ContractSource = source) => resolveContractContext(data, CONTRACT_VARIABLE_KEYS);
const value = (key: string, data: ContractSource = source) => {
  const [group, field] = key.split('.') as [string, string];
  return resolveContractContext(data, [key])[group]![field];
};

describe('catálogo de variáveis do contrato', () => {
  it('não repete chave, e cada chave começa pelo grupo', () => {
    const keys = [...catalog.map((variable) => variable.key), ...legacy];
    expect(new Set(keys).size).toBe(keys.length);
    expect([...CONTRACT_VARIABLE_KEYS].sort()).toEqual([...keys].sort());
    for (const variable of catalog) expect(variable.key).toMatch(new RegExp(`^${variable.group}\\.[a-z_]+$`));
    expect(legacy.sort()).toEqual(['application.date', 'clinic.name', 'patient.birthDate', 'patient.cpf', 'patient.name', 'plan.procedures', 'professional.name', 'professional.registration']);
  });

  it('a API resolve cada chave, e sabe dizer o que falta nas que impedem a geração', () => {
    expect(Object.keys(CONTRACT_RESOLVERS).sort()).toEqual(catalog.map((variable) => variable.key).sort());
    for (const variable of catalog.filter((item) => item.whenEmpty === 'block')) expect(MISSING_VALUES[variable.key]).toBeDefined();
    expect(catalog.filter((item) => item.whenEmpty === 'blank').map((item) => item.key)).toEqual(['contratacao.data_do_evento', 'contratacao.validade', 'valores.forma_de_pagamento', 'valores.parcelas', 'datas.data_prevista']);
  });

  it('o texto que entra no documento é aceito e usa a própria chave', () => {
    for (const variable of catalog) {
      const result = inspectContractTemplate([`<w:p><w:r><w:t>${variable.snippet}</w:t></w:r></w:p>`]);
      expect(result).toEqual({ variables: [variable.key], problems: [] });
    }
  });

  it('o exemplo de cada variável é o formato que o contrato recebe', () => {
    for (const variable of catalog) expect([variable.key, plain(value(variable.key))]).toEqual([variable.key, variable.example]);
  });
});

describe('valores do contrato', () => {
  it('as chaves antigas seguem iguais; o CPF antigo continua sem pontuação', () => {
    const context = all();
    expect(context.patient).toEqual({ name: 'Maria Souza Lima', cpf: '52998224725', birthDate: '05/04/1990' });
    expect(context.paciente!.cpf).toBe('529.982.247-25');
    expect(context.professional).toEqual({ name: 'Dra. Ana Ribeiro', registration: 'CREFITO 12345/CE' });
    expect(context.clinic).toEqual({ name: 'Clínica Bela Pele' });
    expect(context.application).toEqual({ date: '15/01/2027' });
    expect(context.plan).toEqual({ procedures: ['☒ Laser', '☒ Peeling'] });
  });

  it('monta só o que o documento usa', () => {
    expect(resolveContractContext(source, ['paciente.rg', 'patient.name'])).toEqual({ paciente: { rg: '2001002003-4 SSP/CE' }, patient: { name: 'Maria Souza Lima' } });
    expect(resolveContractContext(source, [])).toEqual({});
  });

  it.each([
    [0, 'zero reais'],
    [100, 'um real'],
    [1, 'um centavo'],
    [100_000, 'mil reais'],
    [100_100, 'mil e um reais'],
    [110_000, 'mil e cem reais'],
    [2_134_567, 'vinte e um mil trezentos e quarenta e cinco reais e sessenta e sete centavos'],
    [100_000_000, 'um milhão de reais'],
  ])('%i centavos por extenso: %s', (priceCents, words) => {
    expect(value('valores.total_por_extenso', { ...source, followup: { ...source.followup, priceCents } })).toBe(words);
  });

  it('o saldo não fica negativo, e sem pagamento o valor pago é zero', () => {
    const paidOver = { ...source, payments: [{ amountCents: 200_000, method: 'cash', installments: 1 }] };
    expect(plain(value('valores.saldo', paidOver))).toBe('R$ 0,00');
    const unpaid = { ...source, payments: [], installments: [] };
    expect(plain(value('valores.valor_pago', unpaid))).toBe('R$ 0,00');
    expect(value('valores.forma_de_pagamento', unpaid)).toBeNull();
    expect(value('valores.parcelas', unpaid)).toBeNull();
    expect(plain(value('valores.total', { ...source, followup: { ...source.followup, priceCents: 2_134_567 } }))).toBe('R$ 21.345,67');
  });

  it('lista as parcelas na ordem, uma por linha, e cada forma de pagamento uma vez', () => {
    const data: ContractSource = {
      ...source,
      installments: [{ position: 2, dueOn: '2027-02-10', amountCents: 100_000 }, { position: 1, dueOn: '2027-01-10', amountCents: 50_000 }],
      payments: [{ amountCents: 1, method: 'cash', installments: 1 }, { amountCents: 1, method: 'pix', installments: 1 }, { amountCents: 1, method: 'cash', installments: 1 }, { amountCents: 1, method: 'debit_card', installments: 1 }],
    };
    expect(plain(value('valores.parcelas', data))).toBe('1ª parcela: R$ 500,00, vencimento em 10/01/2027\n2ª parcela: R$ 1.000,00, vencimento em 10/02/2027');
    expect(value('valores.forma_de_pagamento', data)).toBe('dinheiro, Pix e cartão de débito');
  });

  it('contrato de evento não tem valor fechado; o combo aparece uma vez', () => {
    const event: ContractSource = {
      ...source,
      followup: { ...source.followup, offerType: 'event', priceCents: 0 },
      items: [{ procedureName: 'Botox', sessionsTotal: 1 }, { procedureName: 'Laser', comboName: 'Combo facial', sessionsTotal: 2 }, { procedureName: 'Peeling', comboName: 'Combo facial', sessionsTotal: 1 }],
    };
    for (const key of ['valores.total', 'valores.total_por_extenso', 'valores.saldo']) expect(value(key, event)).toBeNull();
    expect(value('contratacao.procedimentos', event)).toEqual(['☒ Botox', '☒ Combo facial']);
    expect(value('contratacao.procedimentos_com_sessoes', event)).toEqual(['☒ Botox (1 sessão)', '☒ Combo facial: Laser (2 sessões), Peeling (1 sessão)']);
    expect(value('contratacao.total_de_sessoes', event)).toBe('4');
  });

  it('dado ausente no cadastro é nulo, nunca um texto inventado', () => {
    const bare: ContractSource = {
      ...source,
      patient: { name: 'Ana', birthDate: null, cpf: null, phone: null, email: null, rg: null, address: null, maritalStatus: null, profession: null },
      clinic: { name: 'Clínica', cnpj: null, address: null, phone: null },
      professional: { ...source.professional, registrationState: null },
      followup: { ...source.followup, eventDate: null, validUntil: null, applicationDate: null },
    };
    const context = all(bare);
    expect(context.paciente).toEqual({ nome: 'Ana', cpf: null, nascimento: null, idade: null, telefone: null, email: null, rg: null, endereco: null, estado_civil: null, profissao: null });
    expect(context.clinica).toEqual({ nome: 'Clínica', cnpj: null, endereco: null, telefone: null });
    expect(context.profissional!.uf).toBeNull();
    expect(context.profissional!.registro).toBe('CREFITO 12345');
    expect(context.contratacao!.data_do_evento).toBeNull();
    expect(context.contratacao!.validade).toBeNull();
    expect(context.datas!.data_prevista).toBeNull();
  });

  it('calcula a idade, escreve a data e formata o telefone', () => {
    expect(ageOn('1990-12-26', '2026-12-26')).toBe('36');
    expect(ageOn('1990-12-27', '2026-12-26')).toBe('35');
    expect(ageOn('2024-02-29', '2025-02-28')).toBe('0');
    expect(ageOn('2024-02-29', '2025-03-01')).toBe('1');
    expect(ageOn('2027-01-01', '2026-12-26')).toBeNull();
    expect(longDate('2027-01-01')).toBe('1º de janeiro de 2027');
    expect(longDate('2027-03-09')).toBe('9 de março de 2027');
    expect(formatPhone('5585988887777')).toBe('(85) 98888-7777');
    expect(formatPhone('5532221100')).toBe('(55) 3222-1100');
    expect(formatPhone('123')).toBe('123');
  });
});
