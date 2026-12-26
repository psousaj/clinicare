import { afterAll, beforeAll, expect, it, spyOn } from 'bun:test';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { and, eq } from 'drizzle-orm';
import PizZip from 'pizzip';
import { PDF } from '@libpdf/core';
import { CONTRACT_VARIABLE_KEYS } from '@clinicare/config/contract-template';
import { CONTRACT_VARIABLE_GROUPS } from '@clinicare/config/contract-variables';
import {
  authUsers, buildPatientAad, closeDatabase, contracts, contractVersions, decryptValue, followupContracts, getDatabase, migrateDatabase,
  patients, platformAdmins, professionals, tenants,
} from '@clinicare/db';
import { app } from './app';
import { civilDateOf } from './civil-date';
import { closeClinic } from './clinic-closure';
import { exportClinic } from './clinic-export';
import { newClinic, removeSeededClinics, signedIn } from './clinic-fixtures';
import { decryptMaterializationContext, defaultContextConfiguration } from './contract-materialization';
import { longDate } from './contract-values';
import { addIntegrationMember, assertSafeIntegrationDatabase, grantIntegrationPlan, integration } from './integration-support';
import { downloadObjectBytes, newObjectKey, uploadObjectBytes } from './storage';

const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const catalog = CONTRACT_VARIABLE_GROUPS.flatMap((group) => group.variables);
const legacyKeys = catalog.flatMap((variable) => variable.legacyKeys ?? []);
const isList = (key: string) => CONTRACT_VARIABLE_GROUPS.some((group) => group.variables.some((variable) => variable.snippet.startsWith('{#') && (variable.key === key || variable.legacyKeys?.includes(key))));

/** Um parágrafo por linha, alinhado à esquerda, numa página A4. */
function docx(lines: string[]) {
  const paragraphs = lines.map((line) => `<w:p><w:r><w:rPr><w:sz w:val="18"/></w:rPr><w:t xml:space="preserve">${line}</w:t></w:r></w:p>`).join('');
  const zip = new PizZip();
  zip.file('[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
  zip.file('_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
  zip.file('word/document.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${paragraphs}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="720" w:right="720" w:bottom="720" w:left="720"/></w:sectPr></w:body></w:document>`);
  return zip.generate({ type: 'uint8array' });
}
/** Uma linha por variável: `chave=[valor]`. */
const line = (key: string) => (isList(key) ? `${key}=[{#${key}}{.}; {/${key}}]` : `${key}=[{${key}}]`);

const PATIENT = {
  fullName: 'Maria Souza Lima', email: 'maria.souza@exemplo.com', phone: '(85) 98888-7777', cpf: '529.982.247-25', birthDate: '1990-04-05',
  rg: '2001002003-4 SSP/CE', address: 'Rua das Flores, 120, Centro, Fortaleza/CE', maritalStatus: 'stable_union', profession: 'Professora',
};
const SECRETS = [PATIENT.rg, PATIENT.address, PATIENT.maritalStatus, PATIENT.profession];

let clinic: Awaited<ReturnType<typeof newClinic>>;
let other: Awaited<ReturnType<typeof newClinic>>;
let headers: Record<string, string>;
let otherHeaders: Record<string, string>;
let operator = '';
const temporary: string[] = [];

const send = (method: string, path: string, body?: unknown, as = headers) => app.request(path, { method, headers: as, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
async function json<T = any>(method: string, path: string, body?: unknown, status = method === 'POST' ? 201 : 200): Promise<T> {
  const response = await send(method, path, body);
  const text = await response.text();
  expect([path, response.status, response.status === status ? '' : text]).toEqual([path, status, '']);
  return JSON.parse(text) as T;
}
const patientRow = async (id: string) => (await getDatabase().select().from(patients).where(eq(patients.id, id)))[0];
const applied = async (id: string) => (await getDatabase().select().from(followupContracts).where(eq(followupContracts.id, id)))[0]!;
const snapshot = async (id: string) => {
  const row = await applied(id);
  return decryptMaterializationContext(clinic.tenantId, id, { ciphertext: row.materializationContextCiphertext!, nonce: row.materializationContextNonce!, keyVersion: row.materializationContextKeyVersion! });
};

/** Espera a geração que roda em segundo plano depois de criar o acompanhamento. */
async function generated(id: string) {
  let row = await applied(id);
  for (let attempt = 0; attempt < 900 && row.status === 'generating'; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    row = await applied(id);
  }
  return row;
}
/** O texto do PDF gerado, numa linha só. */
async function pdfText(id: string) {
  const row = await applied(id);
  expect([row.status, row.generationError]).toEqual(['ready', null]);
  const bytes = await downloadObjectBytes(row.renderedPdfObjectKey!);
  expect(new TextDecoder().decode(bytes.slice(0, 5))).toBe('%PDF-');
  const document = await PDF.load(bytes);
  return document.extractText().map((page) => page.text).join('\n').replace(/\s+/g, ' ');
}
const squash = (value: string) => value.replace(/\s+/g, ' ');

async function publishedContract(title: string, bytes: Uint8Array) {
  const { id } = await json('POST', '/api/contracts', { title, kind: 'standard' });
  const intent = await json('POST', `/api/contracts/${id}/draft/presign`, {}, 200);
  expect((await fetch(intent.uploadUrl, { method: 'PUT', headers: { 'content-type': DOCX }, body: bytes as BodyInit })).ok).toBe(true);
  await json('PUT', `/api/contracts/${id}/draft`, { objectKey: intent.objectKey, contentType: DOCX, contentHash: sha256(bytes), size: bytes.byteLength });
  await json('POST', `/api/contracts/${id}/publish`, {});
  return id as string;
}
async function procedure(name: string) {
  return (await json('POST', '/api/procedures', { name, durationMinutes: 30, priceCents: 10_000 })).id as string;
}
async function plan(name: string, contractId: string, priceCents = 2_134_567) {
  const [laser, peeling] = [await procedure(`Laser ${name}`), await procedure(`Peeling ${name}`)];
  return (await json('POST', '/api/plans', { name, priceCents, validityDays: 180, items: [{ offerType: 'procedure', offerId: laser, sessions: 3 }, { offerType: 'procedure', offerId: peeling, sessions: 1 }], contractIds: [contractId] })).id as string;
}
async function follow(patientId: string, offerType: 'plan' | 'event', offerId: string, extra: Record<string, unknown> = {}) {
  const followup = await json('POST', '/api/followups', { patientId, offerType, offerId, ...extra });
  const id = followup.contracts[0].id as string;
  await generated(id);
  return { followupId: followup.id as string, appliedId: id };
}

integration('variáveis do contrato', () => {
  beforeAll(async () => {
    assertSafeIntegrationDatabase();
    await migrateDatabase();
    clinic = await newClinic('variaveis');
    other = await newClinic('variaveis-vizinha');
    await grantIntegrationPlan(clinic.tenantId, 'pro');
    await grantIntegrationPlan(other.tenantId, 'pro');
    headers = { 'content-type': 'application/json', ...await signedIn(clinic.email) };
    otherHeaders = { 'content-type': 'application/json', ...await signedIn(other.email) };
    await getDatabase().update(tenants).set({ name: 'Clínica Bela Pele', cnpj: '11222333000181', address: 'Av. Santos Dumont, 1500, sala 3, Fortaleza/CE', phone: '8532221100' }).where(eq(tenants.id, clinic.tenantId));
    await getDatabase().update(authUsers).set({ name: 'Dra. Ana Ribeiro' }).where(eq(authUsers.id, clinic.actor.userId));
    await getDatabase().insert(professionals).values({ tenantId: clinic.tenantId, userId: clinic.actor.userId, registrationType: 'CREFITO', registrationNumber: '12345', registrationState: 'CE' });
    operator = `integration-operador-${randomUUID()}@example.test`;
    await getDatabase().insert(platformAdmins).values({ name: 'Operação', email: operator, passwordHash: 'sem-login', active: true });
  }, 60_000);

  afterAll(async () => {
    await removeSeededClinics([clinic?.tenantId, other?.tenantId].filter((id): id is string => !!id));
    await getDatabase().delete(platformAdmins).where(eq(platformAdmins.email, operator));
    await Promise.all(temporary.map((path) => rm(path, { recursive: true, force: true })));
    await closeDatabase();
  });

  it('grava os novos campos do paciente cifrados, presos à clínica e ao cadastro', async () => {
    const created = await json('POST', '/api/patients', { ...PATIENT, fullName: 'Paciente dos Campos', email: 'campos@exemplo.com', phone: '85911112222', cpf: '39053344705', address: '  Rua das Flores, 120,\nCentro  ' });
    expect(created).toMatchObject({ rg: PATIENT.rg, address: 'Rua das Flores, 120, Centro', maritalStatus: 'stable_union', profession: 'Professora' });

    const row = (await patientRow(created.id))!;
    for (const secret of SECRETS) expect(JSON.stringify(row)).not.toContain(secret);
    const value = { ciphertext: row.rgCiphertext!, nonce: row.rgNonce!, keyVersion: row.rgKeyVersion! };
    expect(decryptValue(value, buildPatientAad(clinic.tenantId, created.id, 'rg'))).toBe(PATIENT.rg);
    expect(() => decryptValue(value, buildPatientAad(other.tenantId, created.id, 'rg'))).toThrow();
    expect(() => decryptValue(value, buildPatientAad(clinic.tenantId, randomUUID(), 'rg'))).toThrow();
    expect(() => decryptValue(value, buildPatientAad(clinic.tenantId, created.id, 'profession'))).toThrow();

    // Outra clínica não lê nem altera.
    for (const [method, body] of [['GET', undefined], ['PUT', { rg: 'invadido' }]] as const) {
      expect((await send(method, `/api/patients/${created.id}`, body, otherHeaders)).status).toBe(404);
    }
    // Quem vê o CPF vê estes; a lista também os traz.
    const reception = await addIntegrationMember(app, clinic.tenantId, 'reception');
    expect(await (await send('GET', `/api/patients/${created.id}`, undefined, reception.headers)).json()).toMatchObject({ cpf: '39053344705', rg: PATIENT.rg, profession: 'Professora' });

    // Alterar um campo não mexe nos outros; nulo ou vazio apaga.
    const patched = await json('PUT', `/api/patients/${created.id}`, { profession: 'Arquiteta' });
    expect(patched).toMatchObject({ rg: PATIENT.rg, address: 'Rua das Flores, 120, Centro', maritalStatus: 'stable_union', profession: 'Arquiteta' });
    expect(await json('PUT', `/api/patients/${created.id}`, { rg: null, address: '', maritalStatus: '' })).toMatchObject({ rg: null, address: null, maritalStatus: null, profession: 'Arquiteta' });
    expect(await patientRow(created.id)).toMatchObject({ rgCiphertext: null, rgNonce: null, rgKeyVersion: null, addressCiphertext: null, maritalStatusCiphertext: null });

    for (const [body, message] of [
      [{ address: 'a'.repeat(201) }, 'Endereço: use até 200 caracteres.'],
      [{ profession: 'p'.repeat(81) }, 'Profissão: use até 80 caracteres.'],
      [{ rg: 123 }, 'RG: valor inválido.'],
      [{ maritalStatus: 'solteiro' }, 'Estado civil inválido.'],
    ] as const) {
      const response = await send('PUT', `/api/patients/${created.id}`, body);
      expect([response.status, (await response.json() as { error: string }).error]).toEqual([400, message]);
    }
    // Opcionais: o cadastro continua sem nada disso.
    expect(await json('POST', '/api/patients', { fullName: 'Só o Nome' })).toMatchObject({ rg: null, address: null, maritalStatus: null, profession: null });

    // Apagar o cadastro leva tudo junto.
    await json('POST', `/api/patients/${created.id}/erase`, { confirmName: 'Paciente dos Campos' }, 200);
    expect(await patientRow(created.id)).toBeUndefined();
  }, 60_000);

  it('gera o PDF com todas as variáveis do catálogo e as antigas', async () => {
    const keys = [...catalog.map((variable) => variable.key), ...legacyKeys];
    expect([...keys].sort()).toEqual([...CONTRACT_VARIABLE_KEYS].sort());
    const contractId = await publishedContract('Contrato com tudo', docx(keys.map(line)));
    const planId = await plan('Plano Rejuvenescer', contractId);
    const { id: patientId } = await json('POST', '/api/patients', PATIENT);
    const { followupId, appliedId } = await follow(patientId, 'plan', planId, { contractApplicationDate: '2027-01-15' });

    // Pagamentos e parcelas entram depois; reprocessar lê o que há agora.
    await json('POST', '/api/payments', { followupId, amountCents: 20_000, method: 'pix' });
    await json('POST', '/api/payments', { followupId, amountCents: 30_000, method: 'credit_card', installments: 3 });
    await json('PUT', `/api/followups/${followupId}/installments`, { expectedPriceCents: 2_134_567, installments: [{ dueOn: '2027-01-10', amountCents: 1_134_567 }, { dueOn: '2027-02-10', amountCents: 1_000_000 }] }, 200);
    const reprocessed = await json('POST', `/api/followup-contracts/${appliedId}/reprocess`, {}, 200);
    const contractAfter = reprocessed.contracts[0].id as string;
    const text = await pdfText(contractAfter);

    const today = civilDateOf(new Date());
    const todayText = today.split('-').reverse().join('/');
    const validity = civilDateOf(new Date(Date.now() + 180 * 86_400_000)).split('-').reverse().join('/');
    const age = String(Number(today.slice(0, 4)) - 1990 - (today.slice(5) < '04-05' ? 1 : 0));
    // A ordem dos itens não é fixa: vale a que o snapshot registrou, a mesma em todas as listas.
    const context = await snapshot(contractAfter);
    const names = (context.contratacao!.procedimentos as string[]).map((name) => name.slice(2));
    expect([...names].sort()).toEqual(['Laser Plano Rejuvenescer', 'Peeling Plano Rejuvenescer']);
    const listed = (suffix: (name: string) => string) => names.map((name) => `☒ ${name}${suffix(name)}; `).join('');
    const procedures = listed(() => '');
    const expected: Record<string, string> = {
      'paciente.nome': 'Maria Souza Lima', 'paciente.cpf': '529.982.247-25', 'paciente.nascimento': '05/04/1990', 'paciente.idade': age,
      'paciente.telefone': '(85) 98888-7777', 'paciente.email': 'maria.souza@exemplo.com', 'paciente.rg': PATIENT.rg, 'paciente.endereco': PATIENT.address,
      'paciente.estado_civil': 'em união estável', 'paciente.profissao': 'Professora',
      'clinica.nome': 'Clínica Bela Pele', 'clinica.cnpj': '11.222.333/0001-81', 'clinica.endereco': 'Av. Santos Dumont, 1500, sala 3, Fortaleza/CE', 'clinica.telefone': '(85) 3222-1100',
      'profissional.nome': 'Dra. Ana Ribeiro', 'profissional.registro': 'CREFITO 12345/CE', 'profissional.conselho': 'CREFITO', 'profissional.numero': '12345', 'profissional.uf': 'CE',
      'contratacao.nome': 'Plano Rejuvenescer', 'contratacao.procedimentos': procedures,
      'contratacao.procedimentos_com_sessoes': listed((name) => (name.startsWith('Laser') ? ' (3 sessões)' : ' (1 sessão)')),
      'contratacao.total_de_sessoes': '4', 'contratacao.data_do_evento': '', 'contratacao.validade': validity,
      'valores.total': 'R$ 21.345,67', 'valores.total_por_extenso': 'vinte e um mil trezentos e quarenta e cinco reais e sessenta e sete centavos',
      'valores.valor_pago': 'R$ 500,00', 'valores.saldo': 'R$ 20.845,67', 'valores.forma_de_pagamento': 'Pix e cartão de crédito em 3x',
      'valores.parcelas': '1ª parcela: R$ 11.345,67, vencimento em 10/01/2027 2ª parcela: R$ 10.000,00, vencimento em 10/02/2027',
      'datas.hoje': todayText, 'datas.hoje_por_extenso': longDate(today), 'datas.data_prevista': '15/01/2027',
      'patient.name': 'Maria Souza Lima', 'patient.cpf': '52998224725', 'patient.birthDate': '05/04/1990',
      'professional.name': 'Dra. Ana Ribeiro', 'professional.registration': 'CREFITO 12345/CE', 'clinic.name': 'Clínica Bela Pele',
      'application.date': '15/01/2027', 'plan.procedures': procedures,
    };
    expect(Object.keys(expected).sort()).toEqual([...CONTRACT_VARIABLE_KEYS].sort());
    // O "R$" sai com espaço que não quebra.
    const plain = text.replaceAll('\u00a0', ' ');
    for (const key of keys) expect(plain).toContain(squash(`${key}=[${expected[key]}]`));
    expect(plain).not.toContain('{');
    if (process.env.CONTRACT_E2E_OUTPUT) await writeFile(process.env.CONTRACT_E2E_OUTPUT, await downloadObjectBytes((await applied(contractAfter)).renderedPdfObjectKey!));

    // O snapshot tem só o que o documento usa (aqui, tudo), com o CPF como cada chave o imprime.
    expect(context.paciente!.cpf).toBe('529.982.247-25');
    expect(context.patient!.cpf).toBe('52998224725');

    // A exportação do paciente leva o cadastro e o que os contratos registraram.
    const response = await send('GET', `/api/patients/${patientId}/export`);
    const archive = new PizZip(new Uint8Array(await response.arrayBuffer()));
    const data = JSON.parse(archive.files['dados.json']!.asText());
    expect(data.cadastro).toMatchObject({ rg: PATIENT.rg, endereço: PATIENT.address, estadoCivil: 'em união estável', profissão: 'Professora' });
    const record = data.contratos.find((item: any) => item.situação === 'pronto para assinatura');
    expect(record.dadosDoPacienteNoDocumento).toMatchObject({ nome: 'Maria Souza Lima', cpf: '529.982.247-25', rg: PATIENT.rg, endereço: PATIENT.address, estadoCivil: 'em união estável', profissão: 'Professora', dataDeAplicação: '15/01/2027', saldo: 'R$\u00a020.845,67' });
    const html = archive.files['resumo.html']!.asText();
    for (const label of ['>RG<', '>Endereço<', '>Estado civil<', '>Profissão<']) expect(html).toContain(label);
  }, 180_000);

  it('o snapshot guarda só as variáveis do documento', async () => {
    const contractId = await publishedContract('Contrato mínimo', docx(['{paciente.rg}', '{contratacao.nome}']));
    const planId = await plan('Plano Mínimo', contractId);
    const { id: patientId } = await json('POST', '/api/patients', { fullName: 'Paciente Mínimo', phone: '85933334444', rg: '123' });
    const { appliedId } = await follow(patientId, 'plan', planId);
    expect(await snapshot(appliedId)).toEqual({ paciente: { rg: '123' }, contratacao: { nome: 'Plano Mínimo' } });
  }, 120_000);

  it('não gera sem um dado de identificação, diz o que falta, e gera depois de completar', async () => {
    const contractId = await publishedContract('Contrato exigente', docx(['{paciente.rg} {paciente.estado_civil}', '{valores.parcelas}|{contratacao.validade}|{datas.data_prevista}']));
    const planId = await plan('Plano Exigente', contractId);
    const { id: patientId } = await json('POST', '/api/patients', { fullName: 'Paciente Incompleto', phone: '85944445555' });
    const { followupId, appliedId } = await follow(patientId, 'plan', planId);
    const followup = await json('GET', `/api/followups/${followupId}`);
    expect(followup.contracts[0].generationError).toBe('Faltam o RG do paciente e o estado civil do paciente. Complete o cadastro e gere o contrato de novo.');
    expect((await applied(appliedId)).materializationContextCiphertext).toBeNull();

    await json('PUT', `/api/patients/${patientId}`, { rg: '999', maritalStatus: 'widowed' });
    await json('POST', `/api/followup-contracts/${appliedId}/retry`, {}, 200);
    expect(await pdfText(appliedId)).toContain('999 viúvo(a)');
  }, 120_000);

  it('no contrato de evento, mostra a data e recusa o valor total', async () => {
    const run = async (name: string, lines: string[], phone: string) => {
      const contractId = await publishedContract(name, docx(lines));
      const procedureId = await procedure(`Botox ${name}`);
      const event = await json('POST', '/api/events', { name, eventDate: '2027-03-15', items: [{ kind: 'procedure', procedureId, sessions: 2 }], contractIds: [contractId] });
      const { id: patientId } = await json('POST', '/api/patients', { fullName: `Paciente ${name}`, phone });
      return follow(patientId, 'event', event.id);
    };
    const shown = await run('Dia da Pele', ['{contratacao.nome} em {contratacao.data_do_evento}, pago {valores.valor_pago}', '{#contratacao.procedimentos_com_sessoes}{.}{/contratacao.procedimentos_com_sessoes}'], '85955556666');
    const text = (await pdfText(shown.appliedId)).replaceAll('\u00a0', ' ');
    expect(text).toContain('Dia da Pele em 15/03/2027, pago R$ 0,00');
    expect(text).toContain('☒ Botox Dia da Pele (2 sessões)');

    const refused = await run('Dia do Valor', ['{valores.total}'], '85966667777');
    expect((await json('GET', `/api/followups/${refused.followupId}`)).contracts[0].generationError).toStartWith('Falta o valor total. Contrato de evento não tem valor fechado');
  }, 120_000);

  it('o item que não será realizado não conta nas sessões, e a lista de procedimentos fica como era', async () => {
    const contractId = await publishedContract('Contrato do mutirão', docx(['total=[{contratacao.total_de_sessoes}]', '{#contratacao.procedimentos_com_sessoes}{.}; {/contratacao.procedimentos_com_sessoes}', 'lista=[{#contratacao.procedimentos}{.}; {/contratacao.procedimentos}]']));
    const [botox, peeling] = [await procedure('Botox do mutirão'), await procedure('Peeling do mutirão')];
    const event = await json('POST', '/api/events', { name: 'Mutirão', eventDate: '2027-03-15', items: [{ kind: 'procedure', procedureId: botox, sessions: 2 }, { kind: 'procedure', procedureId: peeling, sessions: 3 }], contractIds: [contractId] });
    const { id: patientId } = await json('POST', '/api/patients', { fullName: 'Paciente Mutirão', phone: '85922223333' });
    const { followupId, appliedId } = await follow(patientId, 'event', event.id);
    const item = (await json('GET', `/api/followups/${followupId}`)).items.find((one: any) => one.procedureName === 'Peeling do mutirão');
    await json('POST', `/api/followups/${followupId}/items/${item.id}/cancel`, {}, 200);

    const reprocessed = await json('POST', `/api/followup-contracts/${appliedId}/reprocess`, {}, 200);
    const text = await pdfText(reprocessed.contracts.find((one: any) => one.status === 'ready').id);
    expect(text).toContain('total=[2]');
    expect(text).toContain('☒ Botox do mutirão (2 sessões);');
    expect(text).not.toContain('Peeling do mutirão (3 sessões)');
    expect(text).toContain('☒ Peeling do mutirão;');
  }, 120_000);

  it('depois de uma falha na conversão, a nova tentativa lê os pagamentos e as parcelas de agora', async () => {
    const contractId = await publishedContract('Contrato de valores', docx(['pago=[{valores.valor_pago}] saldo=[{valores.saldo}]', 'forma=[{valores.forma_de_pagamento}]', 'parcelas=[{valores.parcelas}]']));
    const planId = await plan('Plano Valores', contractId, 100_000);
    const { id: patientId } = await json('POST', '/api/patients', { fullName: 'Paciente Valores', phone: '85911112222' });
    const spawn = spyOn(Bun, 'spawn').mockImplementationOnce(() => { throw new Error('conversor fora do ar'); });
    const { followupId, appliedId } = await follow(patientId, 'plan', planId);
    spawn.mockRestore();
    expect((await applied(appliedId)).status).toBe('failed');

    await json('POST', '/api/payments', { followupId, amountCents: 20_000, method: 'pix' });
    await json('PUT', `/api/followups/${followupId}/installments`, { expectedPriceCents: 100_000, installments: [{ dueOn: '2027-01-10', amountCents: 100_000 }] }, 200);
    await json('POST', `/api/followup-contracts/${appliedId}/retry`, {}, 200);
    const text = (await pdfText(appliedId)).replaceAll('\u00a0', ' ');
    expect(text).toContain('pago=[R$ 200,00] saldo=[R$ 800,00]');
    expect(text).toContain('forma=[Pix]');
    expect(text).toContain('parcelas=[1ª parcela: R$ 1.000,00, vencimento em 10/01/2027]');
  }, 120_000);

  it('uma versão publicada antes das novas variáveis gera como gerava', async () => {
    const bytes = docx(['{patient.name} CPF {patient.cpf} nasc. {patient.birthDate}', '{professional.name} {professional.registration} {clinic.name} [{application.date}]', '{#plan.procedures}{.} {/plan.procedures}']);
    const contractId = await publishedContract('Modelo antigo', docx(['Rascunho']));
    // A linha como a 2.4 a gravava.
    const key = newObjectKey({ tenantId: clinic.tenantId, kind: 'modelos-de-contrato' });
    await uploadObjectBytes(key, bytes, DOCX);
    const contexts = { ...defaultContextConfiguration(), patient: { enabled: true, required: true }, professional: { enabled: true, required: true }, clinic: { enabled: true, required: true }, application: { enabled: true, required: false }, plan: { enabled: true, required: true } };
    const allowed = ['patient.name', 'patient.cpf', 'patient.birthDate', 'professional.name', 'professional.registration', 'clinic.name', 'application.date', 'plan.procedures'];
    await getDatabase().insert(contractVersions).values({
      tenantId: clinic.tenantId, contractId, version: 2, sourceDocxObjectKey: key, sourceDocxHash: sha256(bytes), sourceDocxSize: bytes.byteLength, sourceDocxContentType: DOCX,
      contextConfiguration: contexts, allowedPlaceholders: allowed, requiredPlaceholders: allowed.filter((item) => item !== 'application.date'), origin: 'created',
    });
    await getDatabase().update(contracts).set({ currentVersion: 2 }).where(and(eq(contracts.tenantId, clinic.tenantId), eq(contracts.id, contractId)));

    const planId = await plan('Plano Antigo', contractId);
    const { id: patientId } = await json('POST', '/api/patients', { fullName: 'Paciente Antigo', phone: '85977778888', cpf: '11144477735', birthDate: '1980-12-31' });
    const { appliedId } = await follow(patientId, 'plan', planId);
    const text = await pdfText(appliedId);
    expect(text).toContain('Paciente Antigo CPF 11144477735 nasc. 31/12/1980');
    expect(text).toContain('Dra. Ana Ribeiro CREFITO 12345/CE Clínica Bela Pele []');
    const stored = await snapshot(appliedId);
    const items = stored.plan!.procedures as string[];
    expect([...items].sort()).toEqual(['☒ Laser Plano Antigo', '☒ Peeling Plano Antigo']);
    expect(text).toContain(items.join(' '));
    expect(stored).toEqual({
      patient: { name: 'Paciente Antigo', cpf: '11144477735', birthDate: '31/12/1980' },
      professional: { name: 'Dra. Ana Ribeiro', registration: 'CREFITO 12345/CE' },
      clinic: { name: 'Clínica Bela Pele' }, application: { date: null },
      plan: { procedures: items },
    });
  }, 120_000);

  it('a cópia da clínica leva os novos campos', async () => {
    await json('POST', '/api/patients', { fullName: 'Zulmira Exportada', rg: 'RG-DA-COPIA', address: 'Endereço da cópia', maritalStatus: 'divorced', profession: 'Dentista' });
    await closeClinic({ tenantId: clinic.tenantId, request: 'pedido de teste', operator });
    const out = await mkdtemp(join(tmpdir(), 'clinicare-variaveis-'));
    temporary.push(out);
    await exportClinic({ tenantId: clinic.tenantId, out: join(out, 'copia'), operator });
    const files = await readdir(join(out, 'copia', 'pacientes'));
    const folder = files.find((name) => name.endsWith('zulmira-exportada'))!;
    const data = JSON.parse(await readFile(join(out, 'copia', 'pacientes', folder, 'dados.json'), 'utf8'));
    expect(data.cadastro).toMatchObject({ rg: 'RG-DA-COPIA', endereço: 'Endereço da cópia', estadoCivil: 'divorciado(a)', profissão: 'Dentista' });
  }, 120_000);
});
