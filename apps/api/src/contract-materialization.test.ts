import { describe, expect, it } from 'bun:test';
import PizZip from 'pizzip';
import { CONTRACT_TEMPLATE_CASES } from '@clinicare/config/contract-template-cases';
import { CONTRACT_CONTEXT_INCOMPLETE, GENERIC_GENERATION_ERROR, publicGenerationError, storedGenerationError, assertRequiredContext, defaultContextConfiguration, deriveMaterializationConfiguration, inspectDocxPlaceholders, renderDocx, validateDocxPlaceholders, validatePlaceholderConfiguration } from './contract-materialization';

function docx(text: string) {
  return docxBody(`<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`);
}
function docxBody(body: string) {
  const zip = new PizZip();
  zip.file('[Content_Types].xml', '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
  zip.file('word/document.xml', `<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`);
  return zip.generate({ type: 'uint8array' });
}

describe('contract DOCX materialization', () => {
  const contexts = { ...defaultContextConfiguration(), patient: { enabled: true, required: true }, plan: { enabled: true, required: false } };
  it('discovers and renders scalar and collection placeholders', () => {
    const template = docx('{patient.name} {#plan.procedures}{.}{/plan.procedures}');
    expect(inspectDocxPlaceholders(template)).toEqual(['patient.name', '#plan.procedures', '/plan.procedures']);
    const result = renderDocx(template, { patient: { name: 'Ana' }, plan: { procedures: ['Laser', 'Peeling'] } }, { contexts, allowedPlaceholders: ['patient.name', 'plan.procedures'], requiredPlaceholders: ['patient.name'] });
    const renderedXml = new PizZip(result).file('word/document.xml')!.asText();
    expect(renderedXml).toContain('Ana');
    expect(renderedXml).toContain('Laser');
    expect(renderedXml).toContain('Peeling');
    expect(renderedXml).not.toContain('patient.name');
  });
  it('rejects unknown and disallowed placeholders during publication validation', () => {
    expect(() => validateDocxPlaceholders(docx('{patient.cpf}'), contexts, ['patient.name'], [])).toThrow('não permitida');
    expect(() => validateDocxPlaceholders(docx('{arbitrary.code}'), contexts, ['patient.name'], [])).toThrow('desconhecida');
  });
  it('returns empty optional values and rejects missing required context', () => {
    expect(() => renderDocx(docx('{patient.name}'), {}, { contexts, allowedPlaceholders: ['patient.name'], requiredPlaceholders: ['patient.name'] })).toThrow('Falta o nome do paciente. Complete o cadastro e gere o contrato de novo.');
    expect(() => renderDocx(docx('{patient.name}'), {}, { contexts: { ...contexts, patient: { enabled: true, required: false } }, allowedPlaceholders: ['patient.name'], requiredPlaceholders: [] })).not.toThrow();
  });
  it('derives contexts, allowed and required placeholders from the document', () => {
    const derived = deriveMaterializationConfiguration(docx('{application.date} {#plan.procedures}{.}{/plan.procedures} {patient.cpf} {patient.cpf}'));
    expect(derived.allowedPlaceholders).toEqual(['patient.cpf', 'application.date', 'plan.procedures']);
    expect(derived.requiredPlaceholders).toEqual(['patient.cpf', 'plan.procedures']);
    expect(derived.contexts).toEqual({ ...defaultContextConfiguration(), patient: { enabled: true, required: true }, application: { enabled: true, required: false }, plan: { enabled: true, required: true } });
    expect(validatePlaceholderConfiguration(derived.contexts, derived.allowedPlaceholders, derived.requiredPlaceholders)).toEqual(derived);
    expect(deriveMaterializationConfiguration(docx('Sem variáveis'))).toEqual({ contexts: defaultContextConfiguration(), allowedPlaceholders: [], requiredPlaceholders: [] });
  });
  it('names unknown variables in plain Portuguese', () => {
    expect(() => deriveMaterializationConfiguration(docx('{patient.rg}'))).toThrow('O documento usa a variável {patient.rg}, que não existe.');
    expect(() => deriveMaterializationConfiguration(docx('{patient.rg} {foo}'))).toThrow('variáveis que não existem: {patient.rg}, {foo}.');
  });
  it('leaves a missing application date blank', () => {
    const template = docx('Data: {application.date}.');
    const result = renderDocx(template, { application: { date: null } }, deriveMaterializationConfiguration(template));
    expect(new PizZip(result).file('word/document.xml')!.asText()).toContain('Data: .');
  });
  it('lists every missing value with what to fix', () => {
    let failure: any;
    try { assertRequiredContext({}, ['patient.cpf', 'patient.birthDate', 'professional.registration']); } catch (error) { failure = error; }
    expect(failure.code).toBe(CONTRACT_CONTEXT_INCOMPLETE);
    expect(failure.message).toBe('Faltam o CPF do paciente, a data de nascimento do paciente e o registro profissional. Complete o cadastro, complete o registro profissional em Configurações e gere o contrato de novo.');
  });
  // Mesma tabela que o editor testa: o que um recusa, o outro também recusa.
  for (const { name, xml, variables, invalid } of CONTRACT_TEMPLATE_CASES) {
    it(`campos: ${name}`, () => {
      const template = docxBody(xml);
      if (!invalid.length) {
        expect(deriveMaterializationConfiguration(template).allowedPlaceholders).toEqual(variables as never);
        return;
      }
      let message = '';
      try { deriveMaterializationConfiguration(template); } catch (error) { message = (error as Error).message; }
      expect(message).toContain(invalid[0]!);
    });
  }
  it('rejects a procedures block that starts in a table and ends outside it', () => {
    const cell = '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>{#plan.procedures}{.}</w:t></w:r></w:p></w:tc></w:tr></w:tbl>';
    expect(() => deriveMaterializationConfiguration(docxBody(`${cell}<w:p><w:r><w:t>{/plan.procedures}</w:t></w:r></w:p>`))).toThrow('os dois dentro da mesma tabela ou os dois fora dela');
  });
  it('keeps rendering a published version exactly as before', () => {
    // Recusado ao salvar, mas uma versão já publicada com isto continua gerando (o campo sai em branco).
    const template = docx('[{ patient.name }] {patient.name}');
    expect(() => deriveMaterializationConfiguration(template)).toThrow('{ patient.name }');
    const result = renderDocx(template, { patient: { name: 'Ana' } }, { contexts, allowedPlaceholders: ['patient.name'], requiredPlaceholders: ['patient.name'] });
    expect(new PizZip(result).file('word/document.xml')!.asText()).toContain('[] Ana');
  });

  it('lets only actionable generation failures reach the screen', () => {
    for (const code of [CONTRACT_CONTEXT_INCOMPLETE, 'PROFESSIONAL_PROFILE_REQUIRED']) {
      expect(publicGenerationError(storedGenerationError(Object.assign(new Error('Falta o CPF.'), { code })))).toBe('Falta o CPF.');
    }
    for (const error of [new Error('LibreOffice: /tmp/x.docx'), Object.assign(new Error('raw'), { code: 'CONTRACT_TEMPLATE_INVALID' }), 'texto']) {
      expect(publicGenerationError(storedGenerationError(error))).toBe(GENERIC_GENERATION_ERROR);
    }
    expect(publicGenerationError(null)).toBe(GENERIC_GENERATION_ERROR);
  });
});
