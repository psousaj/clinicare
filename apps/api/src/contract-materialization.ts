import { createHash } from 'node:crypto';
import PizZip from 'pizzip';
import Docxtemplater from 'docxtemplater';
import { buildProtectedAad, decryptValue, encryptValue } from '@clinicare/db';
import { CONTRACT_TEMPLATE_PART, CONTRACT_VARIABLE_KEYS, extractTemplateTags, inspectContractTemplate, templateProblemMessage } from '@clinicare/config/contract-template';
import { CONTRACT_VARIABLE_GROUPS } from '@clinicare/config/contract-variables';

export const CONTRACT_CONTEXT_INCOMPLETE = 'CONTRACT_CONTEXT_INCOMPLETE';
export const DOCX_CONTENT_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
export const PDF_CONTENT_TYPE = 'application/pdf';

export const PLACEHOLDERS = CONTRACT_VARIABLE_KEYS;
export type Placeholder = string;

// Os contextos são o começo de cada chave. Os cinco antigos sempre vão na configuração; os novos, só quando usados,
// para um documento só com chaves antigas derivar a mesma configuração de antes.
const BASE_CONTEXTS = ['patient', 'professional', 'clinic', 'application', 'plan'] as const;
const ADDED_CONTEXTS = ['paciente', 'clinica', 'profissional', 'contratacao', 'valores', 'datas'] as const;
export type ContextName = (typeof BASE_CONTEXTS)[number] | (typeof ADDED_CONTEXTS)[number];
export type MaterializationContext = Partial<Record<ContextName, Record<string, string | string[] | null | undefined>>>;
type ContextRule = { enabled: boolean; required: boolean };
export type ContextConfiguration = Record<(typeof BASE_CONTEXTS)[number], ContextRule> & Partial<Record<(typeof ADDED_CONTEXTS)[number], ContextRule>>;

const contextOf = (placeholder: Placeholder) => placeholder.split('.')[0] as ContextName;
const VARIABLES = new Map(CONTRACT_VARIABLE_GROUPS.flatMap((group) => group.variables)
  .flatMap((variable) => [variable.key, ...(variable.legacyKeys ?? [])].map((key) => [key, variable] as const)));
const isList = (placeholder: Placeholder) => VARIABLES.get(placeholder)!.snippet.startsWith('{#');

const invalid = (message: string, code = 'CONTRACT_TEMPLATE_INVALID') => Object.assign(new Error(message), { code, status: 400 });

export function defaultContextConfiguration(): ContextConfiguration {
  return { patient: { enabled: false, required: false }, professional: { enabled: false, required: false }, clinic: { enabled: false, required: false }, application: { enabled: false, required: false }, plan: { enabled: false, required: false } };
}

export function validateContextConfiguration(value: unknown): ContextConfiguration {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid('A configuração de contextos é inválida.');
  const result = defaultContextConfiguration();
  const known: readonly string[] = [...BASE_CONTEXTS, ...ADDED_CONTEXTS];
  for (const key of [...BASE_CONTEXTS, ...ADDED_CONTEXTS]) {
    const item = (value as Record<string, unknown>)[key];
    if (item === undefined && (ADDED_CONTEXTS as readonly string[]).includes(key)) continue;
    if (!item || typeof item !== 'object' || Array.isArray(item) || typeof (item as any).enabled !== 'boolean' || typeof (item as any).required !== 'boolean') throw invalid(`A configuração do contexto ${key} é inválida.`);
    if ((item as any).required && !(item as any).enabled) throw invalid(`O contexto ${key} não pode ser obrigatório quando está desabilitado.`);
    result[key] = { enabled: (item as any).enabled, required: (item as any).required };
  }
  for (const key of Object.keys(value as object)) if (!known.includes(key)) throw invalid(`Contexto desconhecido: ${key}.`);
  return result;
}

export function validatePlaceholderConfiguration(contexts: unknown, allowed: unknown, required: unknown) {
  const config = validateContextConfiguration(contexts);
  if (!Array.isArray(allowed) || !Array.isArray(required)) throw invalid('A configuração de variáveis é inválida.');
  const allowedSet = new Set(allowed);
  const requiredSet = new Set(required);
  for (const placeholder of [...allowed, ...required]) {
    if (typeof placeholder !== 'string' || !PLACEHOLDERS.includes(placeholder)) throw invalid(`Variável desconhecida: ${String(placeholder)}.`);
  }
  if (allowedSet.size !== allowed.length || requiredSet.size !== required.length) throw invalid('Variáveis duplicadas não são permitidas.');
  for (const placeholder of requiredSet) {
    if (!allowedSet.has(placeholder)) throw invalid(`Variável obrigatória não permitida: ${placeholder}.`);
    const context = config[contextOf(placeholder as Placeholder)];
    if (!context?.enabled || !context.required) throw invalid(`Variável obrigatória exige contexto obrigatório habilitado: ${placeholder}.`);
  }
  for (const placeholder of allowedSet) if (!config[contextOf(placeholder as Placeholder)]?.enabled) throw invalid(`Variável exige contexto habilitado: ${placeholder}.`);
  return { contexts: config, allowedPlaceholders: [...allowedSet] as Placeholder[], requiredPlaceholders: [...requiredSet] as Placeholder[] };
}

// O que falta e o que fazer, pela chave do catálogo. A data prevista só é exigida por versões antigas e é congelada
// ao iniciar o acompanhamento, então a saída é publicar uma versão nova; o mesmo vale para o valor no contrato de evento.
const COMPLETE_PATIENT = 'complete o cadastro';
const COMPLETE_PROFESSIONAL = 'complete o registro profissional em Configurações';
const COMPLETE_CLINIC = 'complete os dados da clínica em Configurações';
const CHECK_PROCEDURES = 'confira os procedimentos do acompanhamento';
const REMOVE_PRICE = 'contrato de evento não tem valor fechado: retire o campo de valor do documento do modelo, publique uma nova versão';
export const MISSING_VALUES: Record<string, readonly [label: string, fix: string]> = {
  'paciente.nome': ['o nome do paciente', COMPLETE_PATIENT],
  'paciente.cpf': ['o CPF do paciente', COMPLETE_PATIENT],
  'paciente.nascimento': ['a data de nascimento do paciente', COMPLETE_PATIENT],
  'paciente.idade': ['a data de nascimento do paciente', COMPLETE_PATIENT],
  'paciente.telefone': ['o telefone do paciente', COMPLETE_PATIENT],
  'paciente.email': ['o e-mail do paciente', COMPLETE_PATIENT],
  'paciente.rg': ['o RG do paciente', COMPLETE_PATIENT],
  'paciente.endereco': ['o endereço do paciente', COMPLETE_PATIENT],
  'paciente.estado_civil': ['o estado civil do paciente', COMPLETE_PATIENT],
  'paciente.profissao': ['a profissão do paciente', COMPLETE_PATIENT],
  'clinica.nome': ['o nome da clínica', 'confira o nome da clínica em Configurações'],
  'clinica.cnpj': ['o CNPJ da clínica', COMPLETE_CLINIC],
  'clinica.endereco': ['o endereço da clínica', COMPLETE_CLINIC],
  'clinica.telefone': ['o telefone da clínica', COMPLETE_CLINIC],
  'profissional.nome': ['o nome do profissional', COMPLETE_PROFESSIONAL],
  'profissional.registro': ['o registro profissional', COMPLETE_PROFESSIONAL],
  'profissional.conselho': ['o conselho do registro profissional', COMPLETE_PROFESSIONAL],
  'profissional.numero': ['o número do registro profissional', COMPLETE_PROFESSIONAL],
  'profissional.uf': ['a UF do registro profissional', COMPLETE_PROFESSIONAL],
  'contratacao.nome': ['o nome do plano ou evento', CHECK_PROCEDURES],
  'contratacao.procedimentos': ['os procedimentos do plano', CHECK_PROCEDURES],
  'contratacao.procedimentos_com_sessoes': ['os procedimentos do plano', CHECK_PROCEDURES],
  'contratacao.total_de_sessoes': ['o total de sessões', CHECK_PROCEDURES],
  'valores.total': ['o valor total', REMOVE_PRICE],
  'valores.total_por_extenso': ['o valor total por extenso', REMOVE_PRICE],
  'valores.valor_pago': ['o valor já pago', CHECK_PROCEDURES],
  'valores.saldo': ['o saldo a pagar', REMOVE_PRICE],
  'datas.hoje': ['a data de hoje', 'tente de novo'],
  'datas.hoje_por_extenso': ['a data de hoje', 'tente de novo'],
  'datas.data_prevista': ['a data de aplicação do contrato', 'altere o documento do modelo, publique uma nova versão'],
};
// As opcionais só ficam obrigatórias em versão antiga configurada à mão.
const missingValue = (placeholder: Placeholder) => {
  const variable = VARIABLES.get(placeholder)!;
  return MISSING_VALUES[variable.key] ?? [variable.label.toLowerCase(), 'altere o documento do modelo, publique uma nova versão'] as const;
};

function openDocx(bytes: Uint8Array) {
  let zip: any;
  try { zip = new PizZip(bytes); } catch { throw invalid('O arquivo DOCX é inválido.'); }
  if (!zip.file('word/document.xml')?.asText()) throw invalid('O arquivo DOCX não possui o documento principal.');
  return zip;
}
const partsXml = (zip: any, pattern: RegExp): string[] => Object.keys(zip.files).filter((name) => pattern.test(name)).map((name) => zip.file(name)?.asText() ?? '');

/** Leitura tolerante, usada na geração das versões publicadas e na importação sem geração de contratos. */
export function inspectDocxPlaceholders(bytes: Uint8Array): string[] {
  return [...new Set(extractTemplateTags(partsXml(openDocx(bytes), /^word\/(document|header|footer)\d*\.xml$/).join('\n')))];
}

// A clínica não configura nada: o próprio DOCX diz o que é usado, e a plataforma decide o que é obrigatório.
export function deriveMaterializationConfiguration(bytes: Uint8Array) {
  const { variables: used, problems } = inspectContractTemplate(partsXml(openDocx(bytes), CONTRACT_TEMPLATE_PART));
  if (problems.length) throw invalid(templateProblemMessage(problems));
  assertRenders(bytes);
  // Ordem do catálogo: o mesmo documento sempre gera a mesma configuração.
  const allowedPlaceholders = PLACEHOLDERS.filter((placeholder) => used.includes(placeholder));
  // Opcionais por natureza (data prevista, validade, parcelas…) ficam em branco; o resto impede a geração.
  const requiredPlaceholders = allowedPlaceholders.filter((placeholder) => VARIABLES.get(placeholder)!.whenEmpty === 'block');
  const contexts = defaultContextConfiguration();
  for (const placeholder of allowedPlaceholders) contexts[contextOf(placeholder)] = { enabled: true, required: false };
  for (const placeholder of requiredPlaceholders) contexts[contextOf(placeholder)]!.required = true;
  return { contexts, allowedPlaceholders, requiredPlaceholders };
}

export function validateDocxPlaceholders(bytes: Uint8Array, contexts: unknown, allowed: unknown, required: unknown) {
  const configuration = validatePlaceholderConfiguration(contexts, allowed, required);
  const tags = inspectDocxPlaceholders(bytes);
  for (const tag of tags) {
    const normalized = tag.replace(/^[#^/]/, '');
    if (!PLACEHOLDERS.includes(normalized)) throw invalid(`Variável desconhecida no documento: ${normalized}.`);
    if (!configuration.allowedPlaceholders.includes(normalized as Placeholder)) throw invalid(`Variável não permitida no documento: ${normalized}.`);
  }
  return { ...configuration, discoveredPlaceholders: tags };
}

const valueOf = (context: MaterializationContext, placeholder: Placeholder) => {
  const [group, field] = placeholder.split('.') as [ContextName, string];
  return context[group]?.[field];
};
function values(context: MaterializationContext): Record<string, unknown> {
  const data: Record<string, Record<string, unknown>> = {};
  for (const placeholder of PLACEHOLDERS) {
    const [group, field] = placeholder.split('.') as [ContextName, string];
    (data[group] ??= {})[field] = valueOf(context, placeholder) ?? (isList(placeholder) ? [] : '');
  }
  return data;
}
function hasValue(context: MaterializationContext, placeholder: Placeholder) {
  const value = valueOf(context, placeholder);
  return Array.isArray(value) ? value.length > 0 : Boolean(value);
}
export function missingPlaceholders(context: MaterializationContext, required: readonly Placeholder[]) {
  return required.filter((placeholder) => !hasValue(context, placeholder));
}
function missingMessage(missing: Placeholder[]) {
  // Chave nova e antiga do mesmo dado aparecem uma vez só.
  const labels = [...new Set(missing.map((placeholder) => missingValue(placeholder)[0]))];
  const list = labels.length > 1 ? `${labels.slice(0, -1).join(', ')} e ${labels.at(-1)}` : labels[0]!;
  const fixes = [...new Set(missing.map((placeholder) => missingValue(placeholder)[1]))].join(', ');
  const verb = labels.length > 1 || labels[0]!.startsWith('os ') ? 'Faltam' : 'Falta';
  return `${verb} ${list}. ${fixes.charAt(0).toUpperCase()}${fixes.slice(1)} e gere o contrato de novo.`;
}
export function assertRequiredContext(context: MaterializationContext, required: readonly Placeholder[]) {
  const missing = missingPlaceholders(context, required);
  if (missing.length) throw Object.assign(new Error(missingMessage(missing)), { code: CONTRACT_CONTEXT_INCOMPLETE, status: 400, missing });
}

// Falhas de geração que a própria pessoa resolve: só essas mensagens voltam na leitura. A marca é o código do erro, posto
// ao gravar; o resto (erro técnico, ou gravado antes da marca) vira a mensagem genérica.
const ACTIONABLE_CODES = [CONTRACT_CONTEXT_INCOMPLETE, 'PROFESSIONAL_PROFILE_REQUIRED'];
export const GENERIC_GENERATION_ERROR = 'Não foi possível gerar o PDF. Tente de novo; se continuar, fale com o suporte.';

export function storedGenerationError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  const code = (error as { code?: unknown } | null)?.code;
  return ACTIONABLE_CODES.includes(code as string) ? `${code}: ${message}` : message;
}

export function publicGenerationError(stored: string | null | undefined): string {
  const code = ACTIONABLE_CODES.find((item) => stored?.startsWith(`${item}: `));
  return code ? stored!.slice(code.length + 2) : GENERIC_GENERATION_ERROR;
}

function fillTemplate(template: Uint8Array, data: Record<string, unknown>): Uint8Array {
  const document = new Docxtemplater(new PizZip(template), {
    paragraphLoop: true,
    linebreaks: true,
    // O erro volta como exceção; o log da biblioteca só repetiria o documento no console.
    errorLogging: false,
    nullGetter: () => '',
    delimiters: { start: '{', end: '}' },
    // Placeholders são caminhos (`patient.name`), não chaves literais com
    // ponto. O parser padrão trata o caminho inteiro como uma chave e,
    // silenciosamente, nullGetter substituía tudo por string vazia.
    parser: (tag: string) => ({
      get: (scope: unknown) => {
        if (tag === '.') return scope;
        return tag.split('.').reduce<unknown>((value, key) =>
          value && typeof value === 'object' ? (value as Record<string, unknown>)[key] : undefined, scope);
      },
    }),
  });
  document.render(data);
  return document.getZip().generate({ type: 'uint8array', compression: 'DEFLATE' });
}

// Gera com dados de exemplo para recusar já no salvamento o que só falharia ao gerar, como um bloco que começa
// numa tabela e termina fora dela.
function assertRenders(bytes: Uint8Array) {
  try {
    const sample = ['Procedimento'];
    fillTemplate(bytes, values({ plan: { procedures: sample }, contratacao: { procedimentos: sample, procedimentos_com_sessoes: sample } }));
  } catch (error: any) {
    const misplaced = (error?.properties?.errors ?? [error]).find((item: any) => item?.properties?.id === 'loop_position_invalid');
    const name = misplaced?.properties?.xtag;
    throw invalid(name
      ? `O bloco {#${name}} e {/${name}} precisa abrir e fechar no mesmo lugar: os dois dentro da mesma tabela ou os dois fora dela.`
      : 'O documento tem um erro nos campos entre chaves e não geraria o contrato. Revise os campos e salve de novo.');
  }
}

export function renderDocx(template: Uint8Array, context: MaterializationContext, configuration: { contexts: unknown; allowedPlaceholders: unknown; requiredPlaceholders: unknown }): Uint8Array {
  const checked = validatePlaceholderConfiguration(configuration.contexts, configuration.allowedPlaceholders, configuration.requiredPlaceholders);
  validateDocxPlaceholders(template, checked.contexts, checked.allowedPlaceholders, checked.requiredPlaceholders);
  assertRequiredContext(context, checked.requiredPlaceholders);
  try {
    const output = fillTemplate(template, values(context));
    if (output.byteLength === 0) throw invalid('O DOCX renderizado está vazio.');
    return output;
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && (error as any).code === CONTRACT_CONTEXT_INCOMPLETE) throw error;
    throw invalid(error instanceof Error ? error.message : 'Falha ao renderizar o DOCX.');
  }
}

export function encryptMaterializationContext(tenantId: string, contractId: string, context: MaterializationContext) {
  const encrypted = encryptValue(JSON.stringify(context), buildProtectedAad(tenantId, 'followup_contracts', contractId, 'materialization_context'));
  return { ciphertext: encrypted.ciphertext, nonce: encrypted.nonce, keyVersion: encrypted.keyVersion, digest: createHash('sha256').update(JSON.stringify(context)).digest('hex') };
}
export function decryptMaterializationContext(tenantId: string, contractId: string, value: { ciphertext: string; nonce: string; keyVersion: number }): MaterializationContext {
  return JSON.parse(decryptValue(value, buildProtectedAad(tenantId, 'followup_contracts', contractId, 'materialization_context'))) as MaterializationContext;
}
