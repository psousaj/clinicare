import { ANAMNESIS_TEMPLATES } from '@clinicare/config/anamnesis-templates';
import { describe, expect, it } from 'vitest';
import { answeredOnly, answerProblems, answerText, formSteps, resumeStep, visibleSteps } from './anamnesisSteps';
import { autofillFor } from './schemaUi';
import { formatPhone, type SchemaField } from './fieldKinds';

const text = (title: string, extra = {}): SchemaField => ({ type: 'string', title, ...extra });
const yesNo = (title: string): SchemaField => ({ type: 'boolean', 'x-kind': 'boolean', title });
const when = (field: string, equals: boolean | string = true) => ({ 'x-visibleWhen': { field, equals } });
const form = (properties: Record<string, SchemaField>, extra = {}) => ({ type: 'object', properties, 'x-propertyOrder': Object.keys(properties), ...extra });
const many = (length: number) => Object.fromEntries(Array.from({ length }, (_, index) => [`q${index + 1}`, text(`Pergunta ${index + 1}`)]));

describe('etapas do formulário', () => {
  it('usa as seções da clínica, na ordem delas; campo sem seção é da primeira e seção vazia não aparece', () => {
    const schema = form({ a: text('A', { 'x-section': 'dois' }), b: text('B'), c: text('C', { 'x-section': 'sumiu' }) }, { 'x-sections': [{ id: 'um', title: 'Um' }, { id: 'vazia', title: 'Vazia' }, { id: 'dois', title: 'Dois' }] });
    expect(formSteps(schema).map(({ id, title, fields }) => [id, title, fields])).toEqual([['um', 'Um', ['b', 'c']], ['dois', 'Dois', ['a']]]);
  });

  it('formulário antigo curto fica numa etapa; o comprido é dividido em partes parecidas, sem perder pergunta', () => {
    expect(formSteps(form(many(6)))).toHaveLength(1);
    const steps = formSteps(form(many(23)));
    expect(steps.flatMap(({ fields }) => fields)).toEqual(Object.keys(many(23)));
    expect(steps.map(({ fields }) => fields.length).every((size) => size >= 3 && size <= 6)).toBe(true);
    expect(steps.every(({ title }) => title === null)).toBe(true);
  });

  it('a pergunta condicional fica na mesma etapa da que a exibe, mesmo longe dela e em cadeia', () => {
    const schema = form({ ...many(5), pai: yesNo('Tem alergia?'), ...Object.fromEntries(Object.entries(many(12)).slice(5)), filho: text('Qual?', when('pai')), neto: text('Desde quando?', when('filho', 'x')) });
    const step = formSteps(schema).find(({ fields }) => fields.includes('pai'))!;
    expect(step.fields).toEqual(expect.arrayContaining(['pai', 'filho', 'neto']));
  });

  it('o texto informativo acompanha a pergunta que vem depois dele', () => {
    const properties = { ...many(5), aviso: text('Aviso', { 'x-kind': 'notice', description: 'Leia.' }), ...Object.fromEntries(Object.entries(many(10)).slice(5)) };
    expect(formSteps(form(properties)).find(({ fields }) => fields.includes('aviso'))!.fields.slice(0, 2)).toEqual(['aviso', 'q6']);
  });

  it('regra em ciclo não trava a divisão', () => {
    expect(formSteps(form({ a: yesNo('A'), b: yesNo('B') })).length).toBe(1);
    expect(formSteps(form({ a: { ...yesNo('A'), ...when('b') }, b: { ...yesNo('B'), ...when('a') } })).flatMap(({ fields }) => fields).sort()).toEqual(['a', 'b']);
  });

  it('etapa inteira escondida pelas respostas é pulada, e os modelos prontos viram uma etapa por seção', () => {
    const schema = form({ a: yesNo('A'), b: text('B', { 'x-section': 'dois', ...when('a') }) }, { 'x-sections': [{ id: 'um', title: 'Um' }, { id: 'dois', title: 'Dois' }] });
    expect(visibleSteps(schema, {}).map(({ id }) => id)).toEqual(['um']);
    expect(visibleSteps(schema, { a: true }).map(({ id }) => id)).toEqual(['um', 'dois']);
    for (const template of ANAMNESIS_TEMPLATES) expect(formSteps(template.schema)).toHaveLength(template.schema['x-sections']!.length);
  });
});

describe('retomada do rascunho', () => {
  const sections = { 'x-sections': [{ id: 'um', title: 'Um' }, { id: 'dois', title: 'Dois' }, { id: 'tres', title: 'Três' }] };
  const schema = form({ a: text('A'), b: text('B', { 'x-section': 'dois' }), c: text('C', { 'x-section': 'dois' }), d: text('D', { 'x-section': 'tres' }) }, { ...sections, required: ['a', 'd'] });
  it.each([
    ['nada respondido: a primeira', {}, 'um'],
    ['só vazios: a primeira', { a: ' ', b: '' }, 'um'],
    ['a primeira completa: a seguinte', { a: 'x' }, 'dois'],
    ['parou no meio de uma etapa: ela', { a: 'x', b: 'y' }, 'dois'],
    ['pulou uma obrigatória lá atrás: volta para ela', { b: 'y' }, 'um'],
    ['tudo respondido: a última', { a: 'x', b: 'y', c: 'z', d: 'w' }, 'tres'],
  ])('%s', (_, answers, expected) => expect(resumeStep(schema, answers)).toBe(expected));
});

describe('respostas', () => {
  it('valida só o visível; lista vazia e texto em branco não valem como resposta obrigatória', () => {
    const schema = form({ a: yesNo('A'), b: text('B', when('a')), c: { type: 'array', 'x-kind': 'multi', uniqueItems: true, items: { type: 'string', enum: ['x', 'y'] }, title: 'C' }, d: text('D', { 'x-kind': 'email', format: 'email' }) }, { required: ['a', 'b', 'c'] });
    expect(answerProblems(schema, { a: false, c: ['x'] })).toEqual({});
    expect(answerProblems(schema, { a: true, b: '  ', c: [], d: 'ana@' })).toEqual({ b: 'Campo obrigatório.', c: 'Campo obrigatório.', d: 'Digite um e-mail completo, como nome@exemplo.com.' });
    expect(answeredOnly(schema, { a: false, b: 'sobrou', c: [], d: 'ana@x.com' })).toEqual({ a: false, d: 'ana@x.com' });
  });

  it('mostra a resposta como texto', () => {
    expect(answerText(yesNo('A'), false)).toBe('Não');
    expect(answerText({ 'x-kind': 'multi' }, ['Rosto', 'Costas'])).toBe('Rosto, Costas');
    expect(answerText({ 'x-kind': 'date' }, '1990-04-12')).toBe('12/04/1990');
    expect(answerText({ 'x-kind': 'scale', maximum: 10 }, 0)).toBe('0 de 10');
    expect(answerText(text('A'), ' ')).toBeNull();
    expect(answerText({ 'x-kind': 'multi' }, [])).toBeNull();
  });

  it('o aparelho só sugere o que é da própria pessoa', () => {
    expect(autofillFor({ 'x-kind': 'phone', title: 'Telefone' })).toBe('tel-national');
    expect(autofillFor({ 'x-kind': 'phone', title: 'Telefone de emergência' })).toBe('off');
    expect(autofillFor({ 'x-kind': 'date', title: 'Data de nascimento' })).toBe('bday');
    expect(autofillFor({ 'x-kind': 'date', title: 'Data da última cirurgia' })).toBe('off');
    expect(autofillFor({ title: 'Nome do médico' })).toBe('off');
    expect(formatPhone('+5585999990000')).toBe('(85) 99999-0000');
  });
});
