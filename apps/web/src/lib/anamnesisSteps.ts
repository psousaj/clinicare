import type { AnamnesisSection } from '@clinicare/config/anamnesis-alerts';
import { answersForSchema, conditionOf, orderedPropertyEntries, visibleFieldKeys } from './conditionalSchema';
import { kindOf, type SchemaField } from './fieldKinds';
import { validateAnswers } from './schemaUi';

// Etapas da anamnese (ADR 0030): as seções que a clínica montou ou, em formulários antigos, uma divisão automática.

type Schema = Record<string, unknown>;
type Answers = Record<string, unknown>;
/** `title` nulo: a etapa saiu da divisão automática e se apresenta só pela posição ("Parte 2 de 4"). */
export type FormStep = { id: string; title: string | null; description?: string; fields: string[] };

/** Até este tamanho, um formulário sem seções cabe numa etapa só. */
const SINGLE_STEP_LIMIT = 6;
const QUESTIONS_PER_STEP = 5;
/** Pergunta condicional quase nunca aparece: pesa menos na conta do tamanho da etapa. */
const DEPENDENT_WEIGHT = 0.5;

export function sectionsOf(schema: Schema): AnamnesisSection[] {
  const sections = schema['x-sections'];
  if (!Array.isArray(sections)) return [];
  return sections.filter((section): section is AnamnesisSection => !!section && typeof section.id === 'string' && typeof section.title === 'string');
}

/** A seção do campo; sem seção, ou com uma que não existe mais, é a primeira. */
export function sectionIdOf(field: SchemaField, sections: readonly AnamnesisSection[]): string | undefined {
  return (sections.find(({ id }) => id === field['x-section']) ?? sections[0])?.id;
}

function rootOf(key: string, properties: ReadonlyMap<string, SchemaField>): string {
  const seen = new Set<string>();
  let current = key;
  while (!seen.has(current)) {
    seen.add(current);
    const parent = conditionOf(properties.get(current)!)?.field;
    if (!parent || !properties.has(parent)) return current;
    current = parent;
  }
  return key;
}

/** Sem seções: blocos de tamanho parecido, sem separar a pergunta condicional da que a exibe nem o aviso do que vem depois dele. */
function automaticSteps(entries: Array<[string, SchemaField]>): FormStep[] {
  const properties = new Map(entries), families = new Map<string, string[]>();
  for (const [key] of entries) {
    const root = rootOf(key, properties);
    families.set(root, [...families.get(root) ?? [], key]);
  }
  const blocks: Array<{ fields: string[]; weight: number }> = [];
  let notices: string[] = [];
  for (const [root, fields] of families) {
    if (fields.length === 1 && kindOf(properties.get(root)!) === 'notice') { notices.push(root); continue; }
    blocks.push({ fields: [...notices, ...fields], weight: 1 + (fields.length - 1) * DEPENDENT_WEIGHT });
    notices = [];
  }
  if (!blocks.length) return notices.length ? [{ id: 'parte-1', title: null, fields: notices }] : [];
  blocks.at(-1)!.fields.push(...notices);

  const total = blocks.reduce((sum, { weight }) => sum + weight, 0);
  const target = total <= SINGLE_STEP_LIMIT ? total : total / Math.ceil(total / QUESTIONS_PER_STEP);
  const steps: string[][] = [[]];
  let filled = 0;
  for (const { fields, weight } of blocks) {
    if (filled > 0 && filled + weight / 2 > target) { steps.push([]); filled = 0; }
    steps.at(-1)!.push(...fields);
    filled += weight;
  }
  return steps.map((fields, index) => ({ id: `parte-${index + 1}`, title: null, fields }));
}

/** Todas as etapas do formulário, sem olhar as respostas: os ids não mudam enquanto a pessoa preenche. */
export function formSteps(schema: Schema): FormStep[] {
  const entries = orderedPropertyEntries(schema) as Array<[string, SchemaField]>, sections = sectionsOf(schema);
  if (!sections.length) return automaticSteps(entries);
  return sections
    .map(({ id, title, description }) => ({ id, title, description, fields: entries.filter(([, field]) => sectionIdOf(field, sections) === id).map(([key]) => key) }))
    .filter(({ fields }) => fields.length > 0);
}

/** As etapas com algo a mostrar para estas respostas, cada uma só com os campos visíveis. */
export function visibleSteps(schema: Schema, answers: Answers): FormStep[] {
  const visible = visibleFieldKeys(schema, answers);
  return formSteps(schema).map((step) => ({ ...step, fields: step.fields.filter((key) => visible.has(key)) })).filter(({ fields }) => fields.length > 0);
}

export const isAnswered = (value: unknown) => value !== undefined && value !== null && !(typeof value === 'string' && !value.trim()) && !(Array.isArray(value) && !value.length);

/** O que vai para a clínica: só o visível e respondido. */
export const answeredOnly = (schema: Schema, answers: Answers): Answers =>
  Object.fromEntries(Object.entries(answersForSchema(schema, answers)).filter(([, value]) => isAnswered(value)));

/** Os campos visíveis com problema e a mensagem de cada um. */
export function answerProblems(schema: Schema, answers: Answers): Record<string, string> {
  const problems: Record<string, string> = {}, visible = visibleFieldKeys(schema, answers);
  const properties = Object.fromEntries((orderedPropertyEntries(schema)).filter(([key, field]) => visible.has(key) && kindOf(field as SchemaField) !== 'notice'));
  const required = (Array.isArray(schema.required) ? schema.required : []).filter((key) => key in properties);
  for (const { property, message } of validateAnswers({ type: 'object', properties, required }, answeredOnly(schema, answers))) {
    // O RJSF escreve `.campo`, `.campo.0` ou, na falta de resposta, só `campo`.
    const key = property?.replace(/^\./, '').split('.')[0];
    if (key && key in properties) problems[key] ??= message ?? 'Valor inválido.';
  }
  return problems;
}

/** Onde retomar um rascunho: a primeira etapa com pendência até onde a pessoa chegou, ou a seguinte à última completa. */
export function resumeStep(schema: Schema, answers: Answers): string | null {
  const steps = visibleSteps(schema, answers), properties = new Map(orderedPropertyEntries(schema));
  const questions = (step: FormStep) => step.fields.filter((key) => kindOf(properties.get(key) as SchemaField) !== 'notice');
  const last = steps.reduce((found, step, index) => questions(step).some((key) => isAnswered(answers[key])) ? index : found, -1);
  if (last < 0) return steps[0]?.id ?? null;
  const complete = questions(steps[last]!).every((key) => isAnswered(answers[key]));
  const reached = Math.min(complete ? last + 1 : last, steps.length - 1);
  const problems = answerProblems(schema, answers), pending = steps.findIndex(({ fields }) => fields.some((key) => key in problems));
  return steps[pending < 0 ? reached : Math.min(pending, reached)]!.id;
}

/** A resposta como texto, ou `null` quando não foi respondida. */
export function answerText(field: SchemaField, value: unknown): string | null {
  if (!isAnswered(value)) return null;
  if (typeof value === 'boolean') return value ? 'Sim' : 'Não';
  if (Array.isArray(value)) return value.map(String).join(', ');
  const text = typeof value === 'object' ? JSON.stringify(value) : String(value);
  const civil = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (civil && (kindOf(field) === 'date' || field.format === 'date')) return `${civil[3]}/${civil[2]}/${civil[1]}`;
  return kindOf(field) === 'scale' ? `${text} de ${field.maximum ?? 10}` : text;
}
