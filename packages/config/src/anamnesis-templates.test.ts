import { describe, expect, it } from 'bun:test';
import { anamnesisAlerts, anamnesisExtensionsError } from './anamnesis-alerts';
import { ANAMNESIS_TEMPLATES } from './anamnesis-templates';

describe('modelos prontos de anamnese', () => {
  it('são os quatro, com aviso de revisão e validade', () => {
    expect(ANAMNESIS_TEMPLATES.map((template) => template.id)).toEqual(['facial', 'corporal', 'laser-depilacao', 'injetaveis']);
    for (const template of ANAMNESIS_TEMPLATES) {
      expect(template.description).toContain('o profissional responsável precisa revisar antes de usar');
      expect(template.validityMonths).toBeGreaterThan(0);
    }
  });

  it.each(ANAMNESIS_TEMPLATES)('$title é um formulário íntegro', ({ schema }) => {
    expect(anamnesisExtensionsError(schema)).toBeNull();
    const keys = Object.keys(schema.properties);
    expect(schema['x-propertyOrder']).toEqual(keys);
    // O editor usa o que vem depois do último `_` como identidade do campo.
    expect(new Set(keys.map((key) => key.slice(key.lastIndexOf('_') + 1))).size).toBe(keys.length);
    const sections = schema['x-sections']!.map((section) => section.id);
    expect(keys.map((key) => sections.indexOf(schema.properties[key]!['x-section']!))).toEqual(keys.map((key) => sections.indexOf(schema.properties[key]!['x-section']!)).sort((a, b) => a - b));
    for (const id of sections) expect(keys.some((key) => schema.properties[key]!['x-section'] === id)).toBe(true);
    for (const key of schema.required!) expect(keys).toContain(key);
    for (const [index, key] of keys.entries()) {
      const condition = schema.properties[key]!['x-visibleWhen'];
      if (!condition) continue;
      // Depende de uma pergunta anterior, de um tipo que a tela sabe usar como condição.
      expect(keys.slice(0, index)).toContain(condition.field);
      expect(['boolean', 'choice']).toContain(schema.properties[condition.field]!['x-kind']!);
    }
  });

  it('sugerem os alertas esperados', () => {
    const labels = new Set(ANAMNESIS_TEMPLATES.flatMap(({ schema }) => Object.values(schema.properties).map((field) => field['x-alert']?.label)));
    for (const label of ['Gestante', 'Amamentando', 'Alergia', 'Anticoagulante', 'Isotretinoína', 'Queloide', 'Condição de saúde', 'Herpes', 'Marca-passo', 'Sensibilidade ao sol', 'Sol recente']) expect(labels).toContain(label);
  });

  it('sinalizam doença autoimune', () => {
    const { schema } = ANAMNESIS_TEMPLATES[0]!;
    const key = Object.keys(schema.properties).find((name) => name.startsWith('condicoes_'))!;
    expect(anamnesisAlerts(schema, { [key]: ['Doença autoimune (lúpus, vitiligo, psoríase etc.)'] })).toMatchObject([{ label: 'Condição de saúde' }]);
    expect(anamnesisAlerts(schema, { [key]: ['Nenhum destes'] })).toEqual([]);
  });
});
