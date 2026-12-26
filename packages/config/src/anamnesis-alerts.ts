/**
 * Extensões do JSON Schema dos formulários de anamnese (ADR 0030): seções e respostas de alerta.
 * Tudo é opcional: formulários antigos, só com `type`, continuam valendo.
 *
 * - raiz `x-sections`: `{ id, title, description? }[]`; no campo, `x-section: <id>`. Campo sem seção é da primeira.
 * - no campo `x-alert`: `{ when: [...], label? }` (sim/não, escolha única, múltipla) ou `{ min, label? }` (escala).
 */
export type AnamnesisSection = { id: string; title: string; description?: string };
export type AnamnesisAlertRule = { when?: Array<string | number | boolean>; min?: number; label?: string };
export type AnamnesisVisibility = { field: string; equals: boolean | string };
export type AnamnesisField = {
  title?: string;
  description?: string;
  type?: string;
  'x-kind'?: string;
  'x-section'?: string;
  'x-alert'?: AnamnesisAlertRule;
  'x-visibleWhen'?: AnamnesisVisibility;
  [key: string]: unknown;
};
export type AnamnesisSchema = {
  type: 'object';
  properties: Record<string, AnamnesisField>;
  required?: string[];
  'x-propertyOrder'?: string[];
  'x-sections'?: AnamnesisSection[];
  [key: string]: unknown;
};

export type AnamnesisAlert = { field: string; title: string; answer: string; label: string | null };
/**
 * Um item de `GET /api/patients/:id/anamnesis-alerts`. `formId` é o id da anamnese aplicada, o mesmo de
 * `/pacientes/$patientId/anamneses/$formId/respostas`.
 */
export type PatientAnamnesisAlert = AnamnesisAlert & { formId: string; formTitle: string; submittedAt: string };

export const ANAMNESIS_MAX_SECTIONS = 30;
export const ANAMNESIS_SECTION_ID = /^[a-z0-9][a-z0-9_-]{0,39}$/;
export const ANAMNESIS_SECTION_TITLE_MAX = 80;
export const ANAMNESIS_SECTION_DESCRIPTION_MAX = 500;
export const ANAMNESIS_ALERT_LABEL_MAX = 80;

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const propertiesOf = (schema: unknown): Record<string, AnamnesisField> =>
  isRecord(schema) && isRecord(schema.properties) ? schema.properties as Record<string, AnamnesisField> : {};

/** Chaves dos campos na ordem de exibição; o `jsonb` reordena `properties`, por isso o `x-propertyOrder`. */
function orderedKeys(schema: unknown): string[] {
  const keys = Object.keys(propertiesOf(schema));
  const order = isRecord(schema) ? schema['x-propertyOrder'] : undefined;
  if (!Array.isArray(order)) return keys;
  const rank = new Map(order.map((key, index) => [key as string, index]));
  return keys.sort((a, b) => (rank.get(a) ?? Number.MAX_SAFE_INTEGER) - (rank.get(b) ?? Number.MAX_SAFE_INTEGER));
}

/** Mesma regra da tela: condição sobre campo inexistente não esconde; ciclo esconde. */
function visibleKeys(properties: Record<string, AnamnesisField>, answers: Record<string, unknown>): Set<string> {
  const visible = (key: string, seen: Set<string>): boolean => {
    if (seen.has(key)) return false;
    const property = properties[key];
    if (!isRecord(property)) return false;
    const condition = property['x-visibleWhen'];
    if (!isRecord(condition) || typeof condition.field !== 'string' || !['boolean', 'string'].includes(typeof condition.equals)) return true;
    if (!Object.hasOwn(properties, condition.field)) return true;
    return Object.is(answers[condition.field], condition.equals) && visible(condition.field, new Set(seen).add(key));
  };
  return new Set(Object.keys(properties).filter((key) => visible(key, new Set())));
}

const shown = (value: unknown) => (typeof value === 'boolean' ? (value ? 'Sim' : 'Não') : String(value));

/** A resposta que casou com a regra, pronta para exibir, ou null. */
function matched(rule: Record<string, unknown>, answer: unknown): string | null {
  // O `min` só vale para número: `when` e `min` nunca se misturam num campo salvo.
  if (typeof rule.min === 'number') return typeof answer === 'number' && answer >= rule.min ? shown(answer) : null;
  if (!Array.isArray(rule.when)) return null;
  const when: unknown[] = rule.when;
  const hits = (Array.isArray(answer) ? answer : [answer]).filter((value) => when.includes(value));
  return hits.length ? hits.map(shown).join(', ') : null;
}

/** As respostas de alerta, na ordem do formulário. Pergunta condicional que não aparece nunca alerta. */
export function anamnesisAlerts(schema: unknown, answers: unknown): AnamnesisAlert[] {
  if (!isRecord(answers)) return [];
  const properties = propertiesOf(schema);
  const visible = visibleKeys(properties, answers);
  return orderedKeys(schema).flatMap((key) => {
    const field = properties[key];
    if (!visible.has(key) || !isRecord(field) || !isRecord(field['x-alert']) || !Object.hasOwn(answers, key)) return [];
    const rule = field['x-alert'] as Record<string, unknown>;
    const answer = matched(rule, answers[key]);
    if (answer === null) return [];
    const title = typeof field.title === 'string' && field.title.trim() ? field.title.trim() : key;
    const label = typeof rule.label === 'string' && rule.label.trim() ? rule.label.trim() : null;
    return [{ field: key, title, answer, label }];
  });
}

/** A resposta ainda é uma das que a pergunta oferece? Texto livre não oferece nenhuma. */
export function anamnesisAnswerOffered(field: AnamnesisField, answer: unknown): boolean {
  if (kindOf(field) === 'scale') return typeof answer === 'number' && answer >= (typeof field.minimum === 'number' ? field.minimum : 0) && answer <= (typeof field.maximum === 'number' ? field.maximum : 10);
  return !!optionsOf(field)?.includes(answer);
}

/** O formulário sem as regras de alerta: é o que o link público entrega ao paciente. */
export function withoutAnamnesisAlerts<T>(schema: T): T {
  if (!isRecord(schema) || !isRecord(schema.properties)) return schema;
  const properties = Object.fromEntries(Object.entries(schema.properties).map(([key, field]) => {
    if (!isRecord(field) || !('x-alert' in field)) return [key, field];
    const { 'x-alert': _hidden, ...rest } = field;
    return [key, rest];
  }));
  return { ...schema, properties };
}

/**
 * Confere seções e alertas de um formulário na hora de salvar; devolve a primeira mensagem, ou null.
 * Sem essas extensões não há o que conferir, então formulários antigos passam.
 */
export function anamnesisExtensionsError(schema: unknown): string | null {
  if (!isRecord(schema)) return null;
  const sections = new Set<string>();
  const list = schema['x-sections'];
  if (list !== undefined) {
    if (!Array.isArray(list)) return 'As seções do formulário estão em um formato inválido.';
    if (list.length > ANAMNESIS_MAX_SECTIONS) return `O formulário aceita no máximo ${ANAMNESIS_MAX_SECTIONS} seções.`;
    for (const section of list) {
      if (!isRecord(section) || typeof section.id !== 'string' || !ANAMNESIS_SECTION_ID.test(section.id)) return 'Há uma seção sem identificador válido.';
      if (sections.has(section.id)) return 'Há duas seções com o mesmo identificador.';
      sections.add(section.id);
      if (typeof section.title !== 'string' || !section.title.trim()) return 'Toda seção precisa de um nome.';
      if (section.title.trim().length > ANAMNESIS_SECTION_TITLE_MAX) return `O nome da seção aceita até ${ANAMNESIS_SECTION_TITLE_MAX} caracteres.`;
      const description = section.description;
      if (description !== undefined && (typeof description !== 'string' || description.length > ANAMNESIS_SECTION_DESCRIPTION_MAX)) return `A descrição da seção aceita até ${ANAMNESIS_SECTION_DESCRIPTION_MAX} caracteres.`;
    }
  }
  for (const [key, field] of Object.entries(propertiesOf(schema))) {
    if (!isRecord(field)) continue;
    const name = `“${typeof field.title === 'string' && field.title.trim() ? field.title.trim() : key}”`;
    const section = field['x-section'];
    if (section !== undefined && (typeof section !== 'string' || !sections.has(section))) return `A pergunta ${name} está em uma seção que não existe.`;
    const error = field['x-alert'] === undefined ? null : alertError(field, field['x-alert'], name);
    if (error) return error;
  }
  return null;
}

/** Que tipo de resposta o campo tem; formulários antigos só têm `type`. */
function kindOf(field: AnamnesisField) {
  if (field['x-kind']) return field['x-kind'];
  if (field.type === 'boolean') return 'boolean';
  if (field.type === 'array') return 'multi';
  return Array.isArray(field.enum) ? 'choice' : 'other';
}

/** Os valores que se pode escolher em sim/não, escolha única e múltipla. */
function optionsOf(field: AnamnesisField): unknown[] | null {
  const items = field.items;
  const options: unknown = kindOf(field) === 'boolean' ? [true, false] : field.enum ?? (isRecord(items) ? items.enum : undefined);
  return Array.isArray(options) ? options : null;
}

function alertError(field: AnamnesisField, rule: unknown, name: string): string | null {
  if (!isRecord(rule)) return `O alerta da pergunta ${name} está em um formato inválido.`;
  if (rule.label !== undefined && (typeof rule.label !== 'string' || rule.label.length > ANAMNESIS_ALERT_LABEL_MAX)) return `O nome do alerta da pergunta ${name} aceita até ${ANAMNESIS_ALERT_LABEL_MAX} caracteres.`;
  const kind = kindOf(field);
  if (kind === 'scale') {
    const low = typeof field.minimum === 'number' ? field.minimum : 0;
    const high = typeof field.maximum === 'number' ? field.maximum : 10;
    if (rule.when !== undefined || typeof rule.min !== 'number' || !Number.isInteger(rule.min) || rule.min < low || rule.min > high) return `O alerta da pergunta ${name} precisa de um valor inicial entre ${low} e ${high}.`;
    return null;
  }
  if (!['boolean', 'choice', 'multi'].includes(kind)) return `A pergunta ${name} não aceita alerta. Use sim/não, escolha única, múltipla escolha ou escala.`;
  if (rule.min !== undefined || !Array.isArray(rule.when) || !rule.when.length) return `Marque ao menos uma resposta de alerta na pergunta ${name}.`;
  const options = optionsOf(field);
  if (!options || rule.when.some((value) => !options.includes(value))) return `O alerta da pergunta ${name} usa uma resposta que não está entre as opções.`;
  if (new Set(rule.when).size !== rule.when.length) return `O alerta da pergunta ${name} tem respostas repetidas.`;
  return null;
}
