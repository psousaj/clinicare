// Casos que a API e o web testam, para a detecção de campos não divergir. Só para testes.

/** Um parágrafo por argumento; um array parte o parágrafo em vários runs, como o Word faz. */
const body = (...paragraphs: (string | string[])[]) =>
  paragraphs.map((runs) => `<w:p>${[runs].flat().map((run) => `<w:r><w:t xml:space="preserve">${run}</w:t></w:r>`).join('')}</w:p>`).join('');

export type ContractTemplateCase = { name: string; xml: string; variables: string[]; invalid: string[] };
const valid = (name: string, xml: string, ...variables: string[]): ContractTemplateCase => ({ name, xml, variables, invalid: [] });
const invalid = (name: string, xml: string, ...texts: string[]): ContractTemplateCase => ({ name, xml, variables: [], invalid: texts });
const loop = 'plan.procedures';

export const CONTRACT_TEMPLATE_CASES: ContractTemplateCase[] = [
  valid('texto sem campos', body('Sem variáveis.')),
  valid('variável partida em runs e parágrafos', body(['{patient.', 'name}'], 'CPF {patient.', 'cpf}'), 'patient.name', 'patient.cpf'),
  valid('bloco de procedimentos em parágrafos', body('{#plan.procedures}', '{.} de {patient.name}', '{/plan.procedures}'), 'patient.name', loop),
  valid('fechamento curto e bloco vazio', body('{#plan.procedures}{.}{/} {^plan.procedures}nenhum{/plan.procedures}'), loop),
  valid('bloco que repete o parágrafo', body('{-w:p plan.procedures}{.}{/plan.procedures}'), loop),
  valid('trecho condicional', body('{#patient.cpf}CPF {patient.cpf}{/patient.cpf}'), 'patient.cpf'),
  valid('procedimentos dentro de condicional', body('{#plan.procedures}{#patient.name}{.}{/patient.name}{/plan.procedures}'), 'patient.name', loop),
  valid('texto de campo do Word', '<w:p><w:r><w:instrText>{ x y }</w:instrText></w:r></w:p>'),

  invalid('espaço nas pontas', body('{ patient.name }'), '{ patient.name }'),
  invalid('espaço no fim', body('{patient.name }'), '{patient.name }'),
  invalid('espaços e acentos', body('{nome do paciente} e {endereço}'), '{nome do paciente}', '{endereço}'),
  invalid('dígitos e símbolos', body('{1} {%} {patient.name|upper} {@patient.name} {=[ ]=}'), '{1}', '{%}', '{patient.name|upper}', '{@patient.name}', '{=[ ]=}'),
  invalid('entidades do XML', body('{a &amp; b}'), '{a & b}'),
  invalid('chaves vazias', body('{} e { }'), '{}', '{ }'),
  invalid('variável que não existe', body('{paciente.apelido}'), '{paciente.apelido}'),
  valid('chaves novas', body('{paciente.nome}, {paciente.estado_civil}, {valores.total_por_extenso}'), 'paciente.nome', 'paciente.estado_civil', 'valores.total_por_extenso'),
  valid('listas novas', body('{#contratacao.procedimentos}{.} {/contratacao.procedimentos}', '{#contratacao.procedimentos_com_sessoes}', '{.}', '{/contratacao.procedimentos_com_sessoes}'), 'contratacao.procedimentos', 'contratacao.procedimentos_com_sessoes'),
  valid('trecho condicional com chave nova', body('{#contratacao.data_do_evento}Evento em {contratacao.data_do_evento}{/contratacao.data_do_evento}'), 'contratacao.data_do_evento'),
  invalid('item fora de uma lista', body('{#paciente.nome}{.}{/paciente.nome}'), '{.}'),
  invalid('grupo sem campo', body('{paciente}'), '{paciente}'),
  invalid('item fora do bloco', body('{.}'), '{.}'),
  invalid('item no bloco invertido', body('{^plan.procedures}{.}{/plan.procedures}'), '{.}'),
  invalid('chave sem fechar', body('CPF {patient.cpf'), '{patient.cpf'),
  invalid('chave sem abrir', body('patient.cpf} aqui'), 'patient.cpf}'),
  invalid('chave dobrada', body('{{patient.name}}'), '{{patient.name}}'),
  invalid('chave solta antes de um campo', body('a { b {patient.name}'), '{ b'),
  invalid('chaves em parágrafos diferentes', body('{ abre', 'fecha }'), '{ abrefecha }'),
  invalid('bloco sem fechar', body('{#plan.procedures}{.}'), '{#plan.procedures}'),
  invalid('bloco sem abrir', body('{/plan.procedures}'), '{/plan.procedures}'),
  invalid('bloco fechado por outro', body('{#plan.procedures}{/patient.name}'), '{/patient.name}', '{#plan.procedures}'),
  invalid('espaço no bloco', body('{# plan.procedures }x{/ plan.procedures }'), '{# plan.procedures }'),
  invalid('bloco sem nome', body('{#}x{/}'), '{#}'),
  invalid('texto excluído com controle de alterações', '<w:p><w:del><w:r><w:delText>{patient.rg}</w:delText></w:r></w:del></w:p>', '{patient.rg}'),
];
