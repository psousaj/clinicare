import { describe, expect, it } from 'vitest';
import { inspectContractTemplate } from '@clinicare/config/contract-template';
import { MAX_TEMPLATE_XML_BYTES, readDocxTemplateParts } from './docx-text';
import { paragraph, testDocx } from './test-docx';

const parts = {
  'word/document.xml': paragraph('Paciente {patient.', 'cpf}'),
  'word/header1.xml': '<w:hdr><w:p><w:r><w:t>{clinic.name}</w:t></w:r></w:p></w:hdr>',
  'word/footer2.xml': '<w:ftr><w:p><w:r><w:t>{application.date}</w:t></w:r></w:p></w:ftr>',
  'word/endnotes.xml': '<w:endnotes><w:t>{fora.do.documento}</w:t></w:endnotes>',
  'word/styles.xml': '<w:styles>{w.styles}</w:styles>',
};
const variablesOf = async (bytes: ArrayBuffer, options?: Parameters<typeof readDocxTemplateParts>[1]) => {
  const xml = await readDocxTemplateParts(bytes, options);
  return xml === null ? null : inspectContractTemplate(xml).variables;
};

describe('readDocxTemplateParts', () => {
  it.each([['stored', false], ['deflated', true]])('reads the document, header and footer parts of a %s DOCX', async (_label, deflate) => {
    expect(await variablesOf(await testDocx(parts, { deflate, comment: 'gerado no teste' }))).toEqual(['patient.cpf', 'clinic.name', 'application.date']);
  });

  it.each([['stored', false], ['deflated', true]])('reads %s entries written with a data descriptor', async (_label, deflate) => {
    const bytes = await testDocx(parts, { deflate, dataDescriptor: true });
    // O cabeçalho local não traz o tamanho: só o diretório central sabe onde os dados terminam.
    expect(new DataView(bytes).getUint32(18, true)).toBe(0);
    expect(await variablesOf(bytes)).toEqual(['patient.cpf', 'clinic.name', 'application.date']);
  });

  it('returns null for bytes it cannot read, leaving the decision to the API', async () => {
    expect(await readDocxTemplateParts(new ArrayBuffer(8))).toBeNull();
    expect(await readDocxTemplateParts(new TextEncoder().encode('não é um zip, apenas texto qualquer').buffer)).toBeNull();
    expect(await readDocxTemplateParts(await testDocx({ 'word/header1.xml': '<w:hdr/>' }))).toBeNull();
  });

  it.each([['stored', false], ['deflated', true]])('returns null for a truncated %s DOCX', async (_label, deflate) => {
    const bytes = await testDocx(parts, { deflate });
    // Sem o fim do arquivo não há registro final; cortado no meio, as posições apontam para fora dos bytes.
    expect(await readDocxTemplateParts(bytes.slice(0, bytes.byteLength - 10))).toBeNull();
    expect(await readDocxTemplateParts(bytes.slice(0, Math.floor(bytes.byteLength / 2)))).toBeNull();
    const end = bytes.byteLength - 22;
    const centralOffset = new DataView(bytes).getUint32(end + 16, true);
    const cut = new Uint8Array(bytes.byteLength - (end - 40));
    cut.set(new Uint8Array(bytes, 0, 40));
    cut.set(new Uint8Array(bytes, end), 40);
    new DataView(cut.buffer).setUint32(cut.length - 22 + 16, centralOffset, true);
    expect(await readDocxTemplateParts(cut.buffer)).toBeNull();
  });

  it('returns null for corrupted deflate data', async () => {
    expect(await readDocxTemplateParts(await testDocx(parts, { deflate: true }))).not.toBeNull();
    expect(await readDocxTemplateParts(await testDocx(parts, { deflate: true, corruptDocument: true }))).toBeNull();
  });

  it.each([['stored', false], ['deflated', true]])('returns null for an encrypted %s entry', async (_label, deflate) => {
    expect(await readDocxTemplateParts(await testDocx(parts, { deflate, encrypted: true }))).toBeNull();
  });

  it.each([['stored', false], ['deflated', true]])('stops past the uncompressed limit summed over the %s parts', async (_label, deflate) => {
    const big = { 'word/document.xml': paragraph('{patient.name}', 'x'.repeat(4000)), 'word/header1.xml': `<w:hdr>${'y'.repeat(4000)}</w:hdr>` };
    const bytes = await testDocx(big, { deflate });
    const xml = await readDocxTemplateParts(bytes);
    expect(xml).not.toBeNull();
    const total = new TextEncoder().encode(xml!.join('')).length;
    expect(await readDocxTemplateParts(bytes, { maxUncompressedBytes: total })).not.toBeNull();
    // Cada parte cabe sozinha no limite; só a soma passa dele.
    expect(await readDocxTemplateParts(bytes, { maxUncompressedBytes: total - 1 })).toBeNull();
    expect(await readDocxTemplateParts(bytes, { maxUncompressedBytes: 100 })).toBeNull();
    expect(MAX_TEMPLATE_XML_BYTES).toBe(32 * 1024 * 1024);
  });
});
