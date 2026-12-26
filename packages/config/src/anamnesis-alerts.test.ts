import { describe, expect, it } from 'bun:test';
import { anamnesisAlerts, anamnesisExtensionsError, withoutAnamnesisAlerts, type AnamnesisField } from './anamnesis-alerts';

const form = (properties: Record<string, AnamnesisField>, extra: Record<string, unknown> = {}) => ({ type: 'object', properties, ...extra });
const boolean = (title: string, label?: string): AnamnesisField => ({ title, type: 'boolean', 'x-kind': 'boolean', 'x-alert': { when: [true], ...(label ? { label } : {}) } });
const multi: AnamnesisField = { title: 'Condições', type: 'array', 'x-kind': 'multi', items: { type: 'string', enum: ['Diabetes', 'Pressão alta', 'Nenhuma'] }, 'x-alert': { when: ['Diabetes', 'Pressão alta'] } };
const scale: AnamnesisField = { title: 'Medo', type: 'integer', minimum: 0, maximum: 10, 'x-kind': 'scale', 'x-alert': { min: 7, label: 'Medo de agulha' } };

describe('anamnesisAlerts', () => {
  it('mostra sim/não como Sim e Não, com o nome do alerta quando há', () => {
    const schema = form({ a: boolean('Grávida?', 'Gestante'), b: { ...boolean('Usa protetor?'), 'x-alert': { when: [false] } }, c: boolean('Fuma?') });
    expect(anamnesisAlerts(schema, { a: true, b: false, c: false })).toEqual([
      { field: 'a', title: 'Grávida?', answer: 'Sim', label: 'Gestante' },
      { field: 'b', title: 'Usa protetor?', answer: 'Não', label: null },
    ]);
  });

  it('na múltipla escolha mostra só as opções marcadas que alertam', () => {
    expect(anamnesisAlerts(form({ m: multi }), { m: ['Nenhuma', 'Pressão alta', 'Diabetes'] }))
      .toEqual([{ field: 'm', title: 'Condições', answer: 'Pressão alta, Diabetes', label: null }]);
    expect(anamnesisAlerts(form({ m: multi }), { m: ['Nenhuma'] })).toEqual([]);
    expect(anamnesisAlerts(form({ m: multi }), { m: [] })).toEqual([]);
  });

  it('na escolha única compara o valor inteiro', () => {
    const choice: AnamnesisField = { title: 'Remédio?', type: 'string', 'x-kind': 'choice', enum: ['Sim', 'Não', 'Não sei'], 'x-alert': { when: ['Sim', 'Não sei'] } };
    expect(anamnesisAlerts(form({ c: choice }), { c: 'Não sei' })).toMatchObject([{ answer: 'Não sei' }]);
    expect(anamnesisAlerts(form({ c: choice }), { c: 'Não' })).toEqual([]);
  });

  it('na escala alerta a partir do mínimo', () => {
    expect(anamnesisAlerts(form({ s: scale }), { s: 7 })).toEqual([{ field: 's', title: 'Medo', answer: '7', label: 'Medo de agulha' }]);
    expect(anamnesisAlerts(form({ s: scale }), { s: 6 })).toEqual([]);
    expect(anamnesisAlerts(form({ s: scale }), { s: '9' })).toEqual([]);
  });

  it('pergunta condicional que não aparece nunca alerta, nem em cadeia', () => {
    const schema = form({
      a: { title: 'Fez?', type: 'boolean' },
      b: { ...boolean('Teve reação?'), 'x-visibleWhen': { field: 'a', equals: true } },
      c: { ...boolean('Foi grave?'), 'x-visibleWhen': { field: 'b', equals: true } },
    });
    expect(anamnesisAlerts(schema, { a: false, b: true, c: true })).toEqual([]);
    expect(anamnesisAlerts(schema, { a: true, b: true, c: true }).map((alert) => alert.field)).toEqual(['b', 'c']);
    // Condição sobre campo que não existe não esconde, como na tela; regra em ciclo esconde.
    expect(anamnesisAlerts(form({ b: { ...boolean('B'), 'x-visibleWhen': { field: 'sumiu', equals: true } } }), { b: true })).toHaveLength(1);
    const cycle = form({ x: { ...boolean('X'), 'x-visibleWhen': { field: 'y', equals: true } }, y: { ...boolean('Y'), 'x-visibleWhen': { field: 'x', equals: true } } });
    expect(anamnesisAlerts(cycle, { x: true, y: true })).toEqual([]);
  });

  it('segue a ordem de exibição', () => {
    const schema = form({ a: boolean('A'), b: boolean('B') }, { 'x-propertyOrder': ['b', 'a'] });
    expect(anamnesisAlerts(schema, { a: true, b: true }).map((alert) => alert.field)).toEqual(['b', 'a']);
  });

  it('tolera formulários antigos e entradas estranhas', () => {
    expect(anamnesisAlerts(form({ a: { type: 'string' }, b: { type: 'boolean' } }), { a: 'x', b: true })).toEqual([]);
    for (const [schema, answers] of [[null, {}], [{}, { a: 1 }], [form({ a: boolean('A') }), null], [form({ a: boolean('A') }), 'texto'], [form({ a: null as never }), { a: true }]]) {
      expect(anamnesisAlerts(schema, answers)).toEqual([]);
    }
  });
});

describe('withoutAnamnesisAlerts', () => {
  it('tira só o alerta, sem mexer no original', () => {
    const schema = form({ a: boolean('A', 'Gestante'), b: { type: 'string', 'x-section': 's' } }, { 'x-sections': [{ id: 's', title: 'S' }] });
    const stripped = withoutAnamnesisAlerts(schema);
    expect(JSON.stringify(stripped)).not.toMatch(/x-alert|Gestante/);
    expect(stripped.properties.a).toEqual({ title: 'A', type: 'boolean', 'x-kind': 'boolean' });
    expect(stripped).toHaveProperty('x-sections', [{ id: 's', title: 'S' }]);
    expect(schema.properties.a!['x-alert']).toBeDefined();
    expect(withoutAnamnesisAlerts({ type: 'object' })).toEqual({ type: 'object' });
  });
});

describe('anamnesisExtensionsError', () => {
  const sections = [{ id: 'saude', title: 'Saúde', description: 'Sobre você.' }];
  it('aceita formulários antigos e os completos', () => {
    expect(anamnesisExtensionsError(form({ a: { type: 'string' } }))).toBeNull();
    expect(anamnesisExtensionsError(form({ a: { ...boolean('A'), 'x-section': 'saude' }, m: multi, s: scale }, { 'x-sections': sections }))).toBeNull();
    // Formulário antigo, sem `x-kind`, que passou a ter alerta.
    expect(anamnesisExtensionsError(form({ a: { type: 'boolean', 'x-alert': { when: [true] } } }))).toBeNull();
  });

  it.each([
    ['seções fora de lista', { 'x-sections': {} }, {}, /formato inválido/],
    ['seções demais', { 'x-sections': Array.from({ length: 31 }, (_, index) => ({ id: `s${index}`, title: 'S' })) }, {}, /no máximo 30/],
    ['seção sem identificador', { 'x-sections': [{ title: 'S' }] }, {}, /identificador válido/],
    ['seção repetida', { 'x-sections': [...sections, ...sections] }, {}, /mesmo identificador/],
    ['seção sem nome', { 'x-sections': [{ id: 's', title: '  ' }] }, {}, /precisa de um nome/],
    ['nome de seção longo', { 'x-sections': [{ id: 's', title: 'x'.repeat(81) }] }, {}, /até 80/],
    ['descrição longa', { 'x-sections': [{ id: 's', title: 'S', description: 'x'.repeat(501) }] }, {}, /até 500/],
    ['seção desconhecida', { 'x-sections': sections }, { a: { title: 'A', type: 'string', 'x-section': 'outra' } }, /seção que não existe/],
    ['seção sem lista', {}, { a: { title: 'A', type: 'string', 'x-section': 'saude' } }, /seção que não existe/],
    ['alerta em texto', {}, { a: { title: 'A', type: 'string', 'x-kind': 'text', 'x-alert': { when: ['x'] } } }, /não aceita alerta/],
    ['alerta vazio', {}, { a: { ...boolean('A'), 'x-alert': { when: [] } } }, /ao menos uma/],
    ['alerta sem objeto', {}, { a: { ...boolean('A'), 'x-alert': true as never } }, /formato inválido/],
    ['valor fora das opções', {}, { m: { ...multi, 'x-alert': { when: ['Asma'] } } }, /não está entre as opções/],
    ['texto em sim/não', {}, { a: { ...boolean('A'), 'x-alert': { when: ['Sim'] } } }, /não está entre as opções/],
    ['valor repetido', {}, { a: { ...boolean('A'), 'x-alert': { when: [true, true] } } }, /repetidas/],
    ['nome de alerta longo', {}, { a: boolean('A', 'x'.repeat(81)) }, /até 80/],
    ['escala sem mínimo', {}, { s: { ...scale, 'x-alert': { when: [7] } } }, /entre 0 e 10/],
    ['escala fora do intervalo', {}, { s: { ...scale, 'x-alert': { min: 11 } } }, /entre 0 e 10/],
    ['mínimo fora da escala', {}, { a: { ...boolean('A'), 'x-alert': { min: 1 } } }, /ao menos uma/],
  ])('recusa %s', (_name, extra, properties, message) => {
    expect(anamnesisExtensionsError(form(properties, extra))).toMatch(message);
  });
});
