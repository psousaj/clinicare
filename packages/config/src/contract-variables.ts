// Catálogo das variáveis de contrato: a fonte única da API e do web. A API resolve cada chave daqui na geração e o
// editor mostra os rótulos, os exemplos e o texto que entra no documento.

export type ContractVariable = {
  key: string;
  label: string;
  /** Como o valor sai no contrato. */
  example: string;
  /** Texto inserido no documento. */
  snippet: string;
  /** Chaves antigas que continuam valendo, com o mesmo valor de antes. */
  legacyKeys?: string[];
  /** `block`: sem o dado, o contrato não é gerado. `blank`: o campo fica em branco. */
  whenEmpty: 'block' | 'blank';
};
export type ContractVariableGroup = {
  id: 'paciente' | 'clinica' | 'profissional' | 'contratacao' | 'valores' | 'datas';
  label: string;
  variables: ContractVariable[];
};

type Extra = Partial<Pick<ContractVariable, 'snippet' | 'legacyKeys' | 'whenEmpty'>>;
const variable = (key: string, label: string, example: string, extra: Extra = {}): ContractVariable =>
  ({ key, label, example, snippet: `{${key}}`, whenEmpty: 'block', ...extra });
/** Lista: o bloco repete o trecho para cada item, que entra em `{.}`. */
const list = (key: string, label: string, example: string, extra: Extra = {}) =>
  variable(key, label, example, { snippet: `{#${key}}{.} {/${key}}`, ...extra });

export const CONTRACT_VARIABLE_GROUPS: ContractVariableGroup[] = [
  { id: 'paciente', label: 'Paciente', variables: [
    variable('paciente.nome', 'Nome do paciente', 'Maria Souza Lima', { legacyKeys: ['patient.name'] }),
    variable('paciente.cpf', 'CPF', '529.982.247-25', { legacyKeys: ['patient.cpf'] }),
    variable('paciente.nascimento', 'Data de nascimento', '05/04/1990', { legacyKeys: ['patient.birthDate'] }),
    variable('paciente.idade', 'Idade (em anos)', '36'),
    variable('paciente.telefone', 'Telefone do paciente', '(85) 98888-7777'),
    variable('paciente.email', 'E-mail do paciente', 'maria.souza@exemplo.com'),
    variable('paciente.rg', 'RG', '2001002003-4 SSP/CE'),
    variable('paciente.endereco', 'Endereço do paciente', 'Rua das Flores, 120, Centro, Fortaleza/CE'),
    variable('paciente.estado_civil', 'Estado civil', 'solteiro(a)'),
    variable('paciente.profissao', 'Profissão', 'Professora'),
  ] },
  { id: 'clinica', label: 'Clínica', variables: [
    variable('clinica.nome', 'Nome da clínica', 'Clínica Bela Pele', { legacyKeys: ['clinic.name'] }),
    variable('clinica.cnpj', 'CNPJ da clínica', '11.222.333/0001-81'),
    variable('clinica.endereco', 'Endereço da clínica', 'Av. Santos Dumont, 1500, sala 3, Fortaleza/CE'),
    variable('clinica.telefone', 'Telefone da clínica', '(85) 3222-1100'),
  ] },
  { id: 'profissional', label: 'Profissional', variables: [
    variable('profissional.nome', 'Nome do profissional', 'Dra. Ana Ribeiro', { legacyKeys: ['professional.name'] }),
    variable('profissional.registro', 'Registro completo', 'CREFITO 12345/CE', { legacyKeys: ['professional.registration'] }),
    variable('profissional.conselho', 'Conselho', 'CREFITO'),
    variable('profissional.numero', 'Número do registro', '12345'),
    variable('profissional.uf', 'UF do registro', 'CE'),
  ] },
  { id: 'contratacao', label: 'Contratação', variables: [
    variable('contratacao.nome', 'Nome do plano ou evento', 'Plano Rejuvenescer'),
    list('contratacao.procedimentos', 'Procedimentos', '☒ Laser ☒ Peeling', { legacyKeys: ['plan.procedures'] }),
    list('contratacao.procedimentos_com_sessoes', 'Procedimentos com sessões', '☒ Laser (3 sessões) ☒ Peeling (1 sessão)'),
    variable('contratacao.total_de_sessoes', 'Total de sessões', '4'),
    variable('contratacao.data_do_evento', 'Data do evento', '15/03/2027', { whenEmpty: 'blank' }),
    variable('contratacao.validade', 'Validade', '30/06/2027', { whenEmpty: 'blank' }),
  ] },
  { id: 'valores', label: 'Valores', variables: [
    variable('valores.total', 'Valor total', 'R$ 1.500,00'),
    variable('valores.total_por_extenso', 'Valor total por extenso', 'mil e quinhentos reais'),
    variable('valores.valor_pago', 'Valor já pago', 'R$ 500,00'),
    variable('valores.saldo', 'Saldo a pagar', 'R$ 1.000,00'),
    variable('valores.forma_de_pagamento', 'Forma de pagamento já registrada', 'Pix e cartão de crédito em 3x', { whenEmpty: 'blank' }),
    variable('valores.parcelas', 'Parcelas e vencimentos', '1ª parcela: R$ 500,00, vencimento em 10/01/2027', { whenEmpty: 'blank' }),
  ] },
  { id: 'datas', label: 'Datas', variables: [
    variable('datas.hoje', 'Data de hoje', '26/12/2026'),
    variable('datas.hoje_por_extenso', 'Data de hoje por extenso', '26 de dezembro de 2026'),
    variable('datas.data_prevista', 'Data prevista do procedimento', '15/01/2027', { legacyKeys: ['application.date'], whenEmpty: 'blank' }),
  ] },
];
