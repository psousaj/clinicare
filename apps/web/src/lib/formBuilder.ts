import type { AnamnesisAlertRule, AnamnesisSection } from '@clinicare/config/anamnesis-alerts';
import { sectionIdOf, sectionsOf } from './anamnesisSteps';
import { conditionOf, orderedPropertyEntries, withPropertyOrder, type VisibilityCondition } from './conditionalSchema';
import { buildField, DEFAULT_OPTIONS, hasOptions, kindOf, optionsOf, type FieldKind, type SchemaField } from './fieldKinds';
import { slugify } from './fields';

// Edição do formulário configurável: cada operação recebe um schema e devolve outro, pronto para salvar.

type Schema = Record<string, unknown>;
export type FieldEntry = [string, SchemaField];
export type FieldPatch = { title?: string; kind?: FieldKind; options?: string[]; required?: boolean; description?: string; visibleWhen?: VisibilityCondition | null; alert?: AnamnesisAlertRule | null };

const SALT_LENGTH = 4;
const saltOf = (identifier: string) => identifier.slice(identifier.lastIndexOf('_') + 1);
// O identificador é derivado do nome + um sufixo aleatório (salt) que evita colisão entre campos de mesmo nome.
const identifierFor = (name: string, salt: string) => `${slugify(name)}_${salt}`;

function newSalt(taken: ReadonlySet<string>) {
  let salt: string;
  do {
    const bytes = crypto.getRandomValues(new Uint8Array(SALT_LENGTH));
    salt = Array.from(bytes, (byte) => (byte % 36).toString(36)).join('');
  } while (taken.has(salt));
  return salt;
}

const insert = <T,>(list: readonly T[], index: number, item: T): T[] => [...list.slice(0, index), item, ...list.slice(index)];

export const fieldsOf = (schema: Schema) => orderedPropertyEntries(schema) as FieldEntry[];
export const requiredOf = (schema: Schema): string[] => Array.isArray(schema.required) ? schema.required as string[] : [];
export const canControlVisibility = (field: SchemaField) => ['boolean', 'choice'].includes(kindOf(field));
export const canAlert = (kind: FieldKind) => ['boolean', 'choice', 'multi', 'scale'].includes(kind);
export const alertOf = (field: SchemaField) => field['x-alert'] as AnamnesisAlertRule | undefined;
export const fieldsIn = (schema: Schema, section: string) => { const sections = sectionsOf(schema); return fieldsOf(schema).filter(([, field]) => sectionIdOf(field, sections) === section); };

const without = (field: SchemaField, name: string): SchemaField => Object.fromEntries(Object.entries(field).filter(([key]) => key !== name));

/** A ordem gravada é a da tela: os campos de cada seção juntos, na ordem das seções. */
function rebuild(schema: Schema, fields: FieldEntry[], { required = requiredOf(schema), sections = sectionsOf(schema) }: { required?: string[]; sections?: AnamnesisSection[] } = {}): Schema {
  const ordered: FieldEntry[] = sections.length
    ? sections.flatMap(({ id }) => fields.filter(([, field]) => sectionIdOf(field, sections) === id).map(([key, field]): FieldEntry => [key, { ...field, 'x-section': id }]))
    : fields.map(([key, field]) => [key, without(field, 'x-section')]);
  const properties = Object.fromEntries(ordered);
  return { ...without(schema, 'x-sections'), type: 'object', properties, required: required.filter((key) => key in properties), ...withPropertyOrder(properties), ...(sections.length ? { 'x-sections': sections } : {}) };
}

function freshKey(schema: Schema, title: string) {
  return identifierFor(title, newSalt(new Set(fieldsOf(schema).map(([key]) => saltOf(key)))));
}

export function addField(schema: Schema, kind: FieldKind, section?: string): { schema: Schema; key: string } {
  const fields = fieldsOf(schema), title = `Campo ${fields.length + 1}`, key = freshKey(schema, title);
  return { key, schema: rebuild(schema, [...fields, [key, { ...buildField(kind, title), ...(section ? { 'x-section': section } : {}) }]]) };
}

export function duplicateField(schema: Schema, key: string): { schema: Schema; key: string } {
  const fields = fieldsOf(schema), index = fields.findIndex(([current]) => current === key), source = fields[index]![1];
  const title = `${source.title ?? ''} (cópia)`, copy = freshKey(schema, title), required = requiredOf(schema);
  return { key: copy, schema: rebuild(schema, insert<FieldEntry>(fields, index + 1, [copy, { ...structuredClone(source), title }]), { required: required.includes(key) ? [...required, copy] : required }) };
}

export function removeField(schema: Schema, key: string): Schema {
  return rebuild(schema, fieldsOf(schema).filter(([current]) => current !== key).map(([current, field]) => [current, conditionOf(field)?.field === key ? without(field, 'x-visibleWhen') : field]));
}

/** O nome novo de cada opção que mudou de texto; `null` para a que saiu. */
function optionChanges(before: string[], after: string[]): (value: unknown) => unknown {
  return (value) => {
    if (typeof value !== 'string' || !before.includes(value)) return value;
    if (before.length === after.length) return after[before.indexOf(value)];
    return after.includes(value) ? value : null;
  };
}

function keptAlert(rule: AnamnesisAlertRule | undefined, changed: (value: unknown) => unknown): AnamnesisAlertRule | undefined {
  if (!rule?.when) return rule;
  const when = [...new Set(rule.when.map(changed).filter((value) => value !== null))] as NonNullable<AnamnesisAlertRule['when']>;
  return when.length ? { ...rule, when } : undefined;
}

/**
 * Ajusta um campo. Regras de exibição e alertas acompanham a opção que mudou de texto; as que dependiam de uma opção que
 * saiu são desligadas, e `cleared` diz quais. `isNew`: só o campo que nunca foi salvo ganha um identificador com o nome
 * novo, porque as respostas já enviadas são achadas pelo identificador.
 */
export function updateField(schema: Schema, key: string, patch: FieldPatch, { isNew = false } = {}): { schema: Schema; key: string; cleared: string[] } {
  const fields = fieldsOf(schema), current = fields.find(([existing]) => existing === key)![1];
  const title = patch.title ?? current.title ?? '', kind = patch.kind ?? kindOf(current);
  const before = optionsOf(current), options = patch.options ?? (before.length ? before : DEFAULT_OPTIONS);
  const cleared: string[] = [];
  let nextKey = isNew && patch.title !== undefined ? identifierFor(title, saltOf(key)) : key;
  if (nextKey !== key && fields.some(([existing]) => existing === nextKey)) nextKey = freshKey(schema, title);

  const next = buildField(kind, title, options), changed = optionChanges(before, options);
  const description = patch.description ?? current.description;
  if (typeof description === 'string' && description) next.description = description;
  if (current['x-section']) next['x-section'] = current['x-section'];
  const condition = patch.visibleWhen !== undefined ? patch.visibleWhen : conditionOf(current);
  if (condition) next['x-visibleWhen'] = condition;
  const sameKind = kind === kindOf(current) || (hasOptions(kind) && hasOptions(kindOf(current)));
  const alert = patch.alert !== undefined ? patch.alert : sameKind ? keptAlert(alertOf(current), changed) : undefined;
  if (alert) next['x-alert'] = alert;
  else if (alertOf(current) && patch.alert === undefined) cleared.push(`O alerta de “${title}” foi desligado.`);

  const entries = fields.map(([existing, field]): FieldEntry => {
    if (existing === key) return [nextKey, next];
    const rule = conditionOf(field);
    if (rule?.field !== key) return [existing, field];
    const equals = patch.options ? changed(rule.equals) : rule.equals;
    const valid = canControlVisibility(next) && equals !== null && (patch.kind === undefined || (kind === 'boolean' ? typeof equals === 'boolean' : options.includes(equals as string)));
    if (!valid) cleared.push(`“${field.title}” voltou a aparecer sempre.`);
    return [existing, valid ? { ...field, 'x-visibleWhen': { field: nextKey, equals } } : without(field, 'x-visibleWhen')];
  });
  const required = requiredOf(schema), isRequired = kind !== 'notice' && (patch.required ?? required.includes(key));
  return { key: nextKey, cleared, schema: rebuild(schema, entries, { required: isRequired ? required.includes(key) ? required.map((item) => item === key ? nextKey : item) : [...required, nextKey] : required.filter((item) => item !== key) }) };
}

/** Põe o campo antes de `before` ou, sem ele, no fim da seção. */
export function placeField(schema: Schema, key: string, { section, before }: { section?: string; before: string | null }): Schema {
  if (before === key) return schema;
  const fields = fieldsOf(schema), moved = fields.find(([current]) => current === key);
  if (!moved) return schema;
  const rest = fields.filter(([current]) => current !== key), index = before === null ? rest.length : rest.findIndex(([current]) => current === before);
  return rebuild(schema, insert<FieldEntry>(rest, index < 0 ? rest.length : index, [key, section ? { ...moved[1], 'x-section': section } : moved[1]]));
}

/** Um lugar para cima ou para baixo. Na ponta da seção, passa para a vizinha; `null` quando não há para onde ir. */
export function moveField(schema: Schema, key: string, direction: -1 | 1): Schema | null {
  const sections = sectionsOf(schema), fields = fieldsOf(schema), field = fields.find(([current]) => current === key)?.[1];
  if (!field) return null;
  const section = sectionIdOf(field, sections), siblings = (section ? fieldsIn(schema, section) : fields).map(([current]) => current), index = siblings.indexOf(key);
  if (siblings[index + direction] !== undefined) return placeField(schema, key, { section, before: (direction < 0 ? siblings[index - 1] : siblings[index + 2]) ?? null });
  const neighbour = sections[sections.findIndex(({ id }) => id === section) + direction]?.id;
  if (!section || !neighbour) return null;
  return placeField(schema, key, { section: neighbour, before: direction < 0 ? null : fieldsIn(schema, neighbour)[0]?.[0] ?? null });
}

/** A primeira divisão guarda o que já existe na "Seção 1" e abre a segunda, vazia. */
export function addSection(schema: Schema): { schema: Schema; id: string } {
  const sections = sectionsOf(schema), taken = new Set(sections.map(({ id }) => id.slice(2)));
  const create = (position: number): AnamnesisSection => { const salt = newSalt(taken); taken.add(salt); return { id: `s-${salt}`, title: `Seção ${position}` }; };
  const next = sections.length || !fieldsOf(schema).length ? [...sections, create(sections.length + 1)] : [create(1), create(2)];
  return { id: next.at(-1)!.id, schema: rebuild(schema, fieldsOf(schema), { sections: next }) };
}

export function updateSection(schema: Schema, id: string, patch: { title?: string; description?: string }): Schema {
  return rebuild(schema, fieldsOf(schema), { sections: sectionsOf(schema).map((section) => {
    if (section.id !== id) return section;
    const { description, ...rest } = { ...section, ...patch };
    return description ? { ...rest, description } : rest;
  }) });
}

/** Tira só a divisão: os campos passam para a seção vizinha. */
export function removeSection(schema: Schema, id: string): Schema {
  const sections = sectionsOf(schema), index = sections.findIndex((section) => section.id === id), rest = sections.filter((section) => section.id !== id);
  const heir = (sections[index - 1] ?? sections[index + 1])?.id;
  return rebuild(schema, fieldsOf(schema).map(([key, field]) => [key, sectionIdOf(field, sections) === id && heir ? { ...field, 'x-section': heir } : field]), { sections: rest });
}

export function moveSection(schema: Schema, id: string, direction: -1 | 1): Schema {
  const sections = [...sectionsOf(schema)], index = sections.findIndex((section) => section.id === id), target = index + direction;
  if (index < 0 || !sections[target]) return schema;
  // Campo sem seção é da primeira: grava a dele antes de a ordem mudar.
  const settled = fieldsOf(schema).map(([key, field]): FieldEntry => [key, { ...field, 'x-section': sectionIdOf(field, sections) }]);
  [sections[index], sections[target]] = [sections[target]!, sections[index]!];
  return rebuild(schema, settled, { sections });
}
