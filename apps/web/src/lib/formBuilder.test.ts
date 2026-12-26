import { anamnesisExtensionsError } from '@clinicare/config/anamnesis-alerts';
import { ANAMNESIS_TEMPLATES } from '@clinicare/config/anamnesis-templates';
import { describe, expect, it } from 'vitest';
import { sectionsOf } from './anamnesisSteps';
import { addField, addSection, duplicateField, fieldsIn, fieldsOf, moveField, moveSection, placeField, removeField, removeSection, updateField } from './formBuilder';

const schema = {
  type: 'object', required: ['tipo_a1b2'], 'x-propertyOrder': ['tipo_a1b2', 'qual_c3d4', 'dor_e5f6'],
  'x-sections': [{ id: 'um', title: 'Um' }, { id: 'dois', title: 'Dois' }],
  properties: {
    tipo_a1b2: { type: 'string', 'x-kind': 'choice', title: 'Tipo', enum: ['Seca', 'Oleosa', 'Mista'], 'x-section': 'um', 'x-alert': { when: ['Oleosa'], label: 'Pele' } },
    qual_c3d4: { type: 'string', title: 'Qual?', 'x-section': 'um', 'x-visibleWhen': { field: 'tipo_a1b2', equals: 'Oleosa' } },
    dor_e5f6: { type: 'integer', 'x-kind': 'scale', minimum: 0, maximum: 10, title: 'Dor', 'x-section': 'dois', 'x-alert': { min: 7 } },
  },
};
const keys = (value: Record<string, unknown>) => fieldsOf(value).map(([key]) => key);
const field = (value: Record<string, unknown>, key: string) => fieldsOf(value).find(([current]) => current === key)![1];

describe('editor de formulário', () => {
  it('mudar o nome de um campo salvo mantém o identificador, a seção e o alerta', () => {
    const next = updateField(schema, 'tipo_a1b2', { title: 'Tipo de pele' });
    expect(next.key).toBe('tipo_a1b2');
    expect(field(next.schema, 'tipo_a1b2')).toMatchObject({ title: 'Tipo de pele', 'x-section': 'um', 'x-alert': { when: ['Oleosa'], label: 'Pele' } });
    expect(next.schema.required).toEqual(['tipo_a1b2']);
  });

  it('num campo novo o identificador segue o nome, e a condição que aponta para ele acompanha', () => {
    const next = updateField(schema, 'tipo_a1b2', { title: 'Tipo de pele' }, { isNew: true });
    expect(next.key).toBe('tipo_de_pele_a1b2');
    expect(field(next.schema, 'qual_c3d4')['x-visibleWhen']).toEqual({ field: 'tipo_de_pele_a1b2', equals: 'Oleosa' });
    expect(next.schema.required).toEqual(['tipo_de_pele_a1b2']);
  });

  it('a opção que muda de texto leva junto o alerta e a condição', () => {
    const next = updateField(schema, 'tipo_a1b2', { options: ['Seca', 'Muito oleosa', 'Mista'] });
    expect(field(next.schema, 'tipo_a1b2')['x-alert']).toEqual({ when: ['Muito oleosa'], label: 'Pele' });
    expect(field(next.schema, 'qual_c3d4')['x-visibleWhen']).toEqual({ field: 'tipo_a1b2', equals: 'Muito oleosa' });
    expect(next.cleared).toEqual([]);
  });

  it('a opção que sai desliga o que dependia dela, e diz o que foi', () => {
    const next = updateField(schema, 'tipo_a1b2', { options: ['Seca', 'Mista'] });
    expect(field(next.schema, 'tipo_a1b2')).not.toHaveProperty('x-alert');
    expect(field(next.schema, 'qual_c3d4')).not.toHaveProperty('x-visibleWhen');
    expect(next.cleared).toEqual(['O alerta de “Tipo” foi desligado.', '“Qual?” voltou a aparecer sempre.']);
    expect(updateField(schema, 'tipo_a1b2', { options: ['Oleosa', 'Mista'] }).cleared).toEqual([]);
    expect(updateField(schema, 'dor_e5f6', { kind: 'text' }).cleared).toEqual(['O alerta de “Dor” foi desligado.']);
  });

  it('duplica logo abaixo, com identificador novo e as mesmas regras', () => {
    const { schema: next, key } = duplicateField(schema, 'tipo_a1b2');
    expect(keys(next)).toEqual(['tipo_a1b2', key, 'qual_c3d4', 'dor_e5f6']);
    expect(field(next, key)).toMatchObject({ title: 'Tipo (cópia)', enum: ['Seca', 'Oleosa', 'Mista'], 'x-section': 'um', 'x-alert': { when: ['Oleosa'] } });
    expect(next.required).toEqual(['tipo_a1b2', key]);
  });

  it('move dentro da seção e passa para a vizinha na ponta', () => {
    const down = moveField(schema, 'tipo_a1b2', 1)!;
    expect(keys(down)).toEqual(['qual_c3d4', 'tipo_a1b2', 'dor_e5f6']);
    const across = moveField(down, 'tipo_a1b2', 1)!;
    expect(fieldsIn(across, 'dois').map(([key]) => key)).toEqual(['tipo_a1b2', 'dor_e5f6']);
    expect(fieldsIn(moveField(across, 'tipo_a1b2', -1)!, 'um').map(([key]) => key)).toEqual(['qual_c3d4', 'tipo_a1b2']);
    expect(moveField(schema, 'tipo_a1b2', -1)).toBeNull();
    expect(moveField(schema, 'dor_e5f6', 1)).toBeNull();
    expect(keys(placeField(schema, 'dor_e5f6', { section: 'um', before: 'qual_c3d4' }))).toEqual(['tipo_a1b2', 'dor_e5f6', 'qual_c3d4']);
  });

  it('seções: criar guarda o que existe na primeira, desfazer passa os campos para a vizinha', () => {
    const plain = { type: 'object', properties: { a: { type: 'string', title: 'A' } } };
    const divided = addSection(plain);
    expect(sectionsOf(divided.schema)).toHaveLength(2);
    expect(fieldsIn(divided.schema, sectionsOf(divided.schema)[0]!.id).map(([key]) => key)).toEqual(['a']);
    expect(anamnesisExtensionsError(divided.schema)).toBeNull();
    const undone = removeSection(schema, 'dois');
    expect(fieldsIn(undone, 'um').map(([key]) => key)).toEqual(['tipo_a1b2', 'qual_c3d4', 'dor_e5f6']);
    const none = removeSection(undone, 'um');
    expect(none).not.toHaveProperty('x-sections');
    expect(field(none, 'dor_e5f6')).not.toHaveProperty('x-section');
    expect(keys(moveSection(schema, 'dois', -1))).toEqual(['dor_e5f6', 'tipo_a1b2', 'qual_c3d4']);
  });

  it('remover um campo solta quem dependia dele, e tudo que o editor faz passa na conferência da API', () => {
    expect(field(removeField(schema, 'tipo_a1b2'), 'qual_c3d4')).not.toHaveProperty('x-visibleWhen');
    for (const { schema: template } of ANAMNESIS_TEMPLATES) {
      const added = addField(template, 'multi', template['x-sections']![1]!.id), first = keys(template)[0]!;
      for (const next of [added.schema, duplicateField(template, first).schema, moveSection(template, template['x-sections']![0]!.id, 1), removeSection(template, template['x-sections']![0]!.id)]) expect(anamnesisExtensionsError(next)).toBeNull();
    }
  });
});
