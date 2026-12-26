import { describe, expect, it } from 'bun:test';
import { ANAMNESIS_TEMPLATES } from '@clinicare/config/anamnesis-templates';
import { formFields } from './clinic-export';
import { questionnaire } from './patient-export';

// Seções e alertas (ADR 0030) não mudam o que a exportação entrega: perguntas e respostas legíveis, na ordem.
describe('exportação de formulários com seções e alertas', () => {
  const { schema } = ANAMNESIS_TEMPLATES.find((template) => template.id === 'injetaveis')!;
  const keys = schema['x-propertyOrder']!;
  const keyOf = (name: string) => keys.find((key) => key.slice(0, key.lastIndexOf('_')) === name)!;

  it('a do paciente junta cada resposta à pergunta, sem os detalhes que não apareceram', () => {
    const rows = questionnaire(schema, { [keyOf('gestante')]: false, [keyOf('toxina')]: true, [keyOf('toxina_qual')]: 'Em março', [keyOf('agulha')]: 8 });
    expect(rows).toContainEqual({ pergunta: 'Está grávida ou acha que pode estar?', resposta: 'Não' });
    expect(rows).toContainEqual({ pergunta: 'Quando foi a última vez?', resposta: 'Em março' });
    expect(rows).toContainEqual({ pergunta: 'De 0 a 10, quanto você tem medo de agulha?', resposta: 8 });
    expect(rows.map((row) => row.pergunta)).not.toContain('A quê?');
    expect(JSON.stringify(rows)).not.toMatch(/x-alert|x-section/);
  });

  it('a da clínica lista as perguntas na ordem', () => {
    const fields = formFields(schema);
    expect(fields.map((field) => field.pergunta)).toEqual(keys.map((key) => schema.properties[key]!.title!));
    expect(fields.find((field) => field.pergunta === 'Marque o que você tem ou já teve')!.opções).toContain('Diabetes');
  });
});
