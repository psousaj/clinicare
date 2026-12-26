import { createHash } from 'node:crypto';
import PizZip from 'pizzip';
import Docxtemplater from 'docxtemplater';
import { buildProtectedAad, decryptValue, encryptValue } from '@clinicare/db';
import { CONTRACT_TEMPLATE_PART, CONTRACT_VARIABLE_KEYS, extractTemplateTags, inspectContractTemplate, templateProblemMessage } from '@clinicare/config/contract-template';

export const CONTRACT_CONTEXT_INCOMPLETE = 'CONTRACT_CONTEXT_INCOMPLETE';
export const DOCX_CONTENT_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
export const PDF_CONTENT_TYPE = 'application/pdf';

export const PLACEHOLDERS = CONTRACT_VARIABLE_KEYS;
export type Placeholder = (typeof PLACEHOLDERS)[number];
export type MaterializationContext = {
  patient?: { name?: string | null; cpf?: string | null; birthDate?: string | null };
  professional?: { name?: string | null; registration?: string | null };
  clinic?: { name?: string | null };
  application?: { date?: string | null };
  plan?: { procedures?: string[] | null };
};
export type ContextConfiguration = Record<'patient' | 'professional' | 'clinic' | 'application' | 'plan', { enabled: boolean; required: boolean }>;

const PLACEHOLDER_CONTEXT: Record<Placeholder, keyof MaterializationContext> = {
  'patient.name': 'patient', 'patient.cpf': 'patient', 'patient.birthDate': 'patient',
  'professional.name': 'professional', 'professional.registration': 'professional',
  'clinic.name': 'clinic', 'application.date': 'application', 'plan.procedures': 'plan',
};
const invalid = (message: string, code = 'CONTRACT_TEMPLATE_INVALID') => Object.assign(new Error(message), { code, status: 400 });

export function defaultContextConfiguration(): ContextConfiguration {
  return { patient: { enabled: false, required: false }, professional: { enabled: false, required: false }, clinic: { enabled: false, required: false }, application: { enabled: false, required: false }, plan: { enabled: false, required: false } };
}

export function validateContextConfiguration(value: unknown): ContextConfiguration {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid('A configuração de contextos é inválida.');
  const result = defaultContextConfiguration();
  for (const key of Object.keys(result) as Array<keyof ContextConfiguration>) {
    const item = (value as Record<string, unknown>)[key];
    if (!item || typeof item !== 'object' || Array.isArray(item) || typeof (item as any).enabled !== 'boolean' || typeof (item as any).required !== 'boolean') throw invalid(`A configuração do contexto ${key} é inválida.`);
    if ((item as any).required && !(item as any).enabled) throw invalid(`O contexto ${key} não pode ser obrigatório quando está desabilitado.`);
    result[key] = { enabled: (item as any).enabled, required: (item as any).required };
  }
  for (const key of Object.keys(value as object)) if (!(key in result)) throw invalid(`Contexto desconhecido: ${key}.`);
  return result;
}

export function validatePlaceholderConfiguration(contexts: unknown, allowed: unknown, required: unknown) {
  const config = validateContextConfiguration(contexts);
  if (!Array.isArray(allowed) || !Array.isArray(required)) throw invalid('A configuração de variáveis é inválida.');
  const allowedSet = new Set(allowed);
  const requiredSet = new Set(required);
  for (const placeholder of [...allowed, ...required]) {
    if (typeof placeholder !== 'string' || !(PLACEHOLDERS as readonly string[]).includes(placeholder)) throw invalid(`Variável desconhecida: ${String(placeholder)}.`);
  }
  if (allowedSet.size !== allowed.length || requiredSet.size !== required.length) throw invalid('Variáveis duplicadas não são permitidas.');
  for (const placeholder of requiredSet) {
    if (!allowedSet.has(placeholder)) throw invalid(`Variável obrigatória não permitida: ${placeholder}.`);
    const context = PLACEHOLDER_CONTEXT[placeholder as Placeholder];
    if (!config[context].enabled || !config[context].required) throw invalid(`Variável obrigatória exige contexto obrigatório habilitado: ${placeholder}.`);
  }
  for (const placeholder of allowedSet) if (!config[PLACEHOLDER_CONTEXT[placeholder as Placeholder]].enabled) throw invalid(`Variável exige contexto habilitado: ${placeholder}.`);
  return { contexts: config, allowedPlaceholders: [...allowedSet] as Placeholder[], requiredPlaceholders: [...requiredSet] as Placeholder[] };
}

const VARIABLE_LABELS: Record<Placeholder, string> = {
  'patient.name': 'o nome do paciente', 'patient.cpf': 'o CPF do paciente', 'patient.birthDate': 'a data de nascimento do paciente',
  'professional.name': 'o nome do profissional', 'professional.registration': 'o registro profissional',
  'clinic.name': 'o nome da clínica', 'application.date': 'a data de aplicação do contrato', 'plan.procedures': 'os procedimentos do plano',
};
// O que fazer quando falta um valor, por grupo. A data de aplicação só é exigida por versões antigas e é
// congelada ao iniciar o acompanhamento, então a saída é publicar uma versão nova.
const MISSING_FIXES: Record<keyof MaterializationContext, string> = {
  patient: 'complete o cadastro',
  professional: 'complete o registro profissional em Configurações',
  clinic: 'confira o nome da clínica em Configurações',
  application: 'altere o documento do modelo, publique uma nova versão',
  plan: 'confira os procedimentos do acompanhamento',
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
  // A data de aplicação é opcional por natureza: sem ela o campo fica em branco.
  const requiredPlaceholders = allowedPlaceholders.filter((placeholder) => placeholder !== 'application.date');
  const contexts = defaultContextConfiguration();
  for (const placeholder of allowedPlaceholders) contexts[PLACEHOLDER_CONTEXT[placeholder]].enabled = true;
  for (const placeholder of requiredPlaceholders) contexts[PLACEHOLDER_CONTEXT[placeholder]].required = true;
  return { contexts, allowedPlaceholders, requiredPlaceholders };
}

export function validateDocxPlaceholders(bytes: Uint8Array, contexts: unknown, allowed: unknown, required: unknown) {
  const configuration = validatePlaceholderConfiguration(contexts, allowed, required);
  const tags = inspectDocxPlaceholders(bytes);
  for (const tag of tags) {
    const normalized = tag.replace(/^[#^/]/, '');
    if (!(PLACEHOLDERS as readonly string[]).includes(normalized)) throw invalid(`Variável desconhecida no documento: ${normalized}.`);
    if (!configuration.allowedPlaceholders.includes(normalized as Placeholder)) throw invalid(`Variável não permitida no documento: ${normalized}.`);
  }
  return { ...configuration, discoveredPlaceholders: tags };
}

function values(context: MaterializationContext): Record<string, unknown> {
  return {
    patient: { name: context.patient?.name ?? '', cpf: context.patient?.cpf ?? '', birthDate: context.patient?.birthDate ?? '' },
    professional: { name: context.professional?.name ?? '', registration: context.professional?.registration ?? '' },
    clinic: { name: context.clinic?.name ?? '' },
    application: { date: context.application?.date ?? '' },
    plan: { procedures: context.plan?.procedures ?? [] },
  };
}
function hasValue(context: MaterializationContext, placeholder: Placeholder) {
  if (placeholder === 'plan.procedures') return Array.isArray(context.plan?.procedures) && context.plan.procedures.length > 0;
  const [contextKey, field] = placeholder.split('.') as [keyof MaterializationContext, string];
  return Boolean((context[contextKey] as Record<string, unknown> | undefined)?.[field]);
}
export function missingPlaceholders(context: MaterializationContext, required: readonly Placeholder[]) {
  return required.filter((placeholder) => !hasValue(context, placeholder));
}
function missingMessage(missing: Placeholder[]) {
  const labels = missing.map((placeholder) => VARIABLE_LABELS[placeholder]);
  const list = labels.length > 1 ? `${labels.slice(0, -1).join(', ')} e ${labels.at(-1)}` : labels[0]!;
  const fixes = [...new Set(missing.map((placeholder) => MISSING_FIXES[PLACEHOLDER_CONTEXT[placeholder]]))].join(', ');
  const verb = missing.length > 1 || missing[0] === 'plan.procedures' ? 'Faltam' : 'Falta';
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
    fillTemplate(bytes, values({ plan: { procedures: ['Procedimento'] } }));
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
