import { afterAll, beforeAll, expect, it, spyOn } from 'bun:test';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { and, eq, sql } from 'drizzle-orm';
import PizZip from 'pizzip';
import {
  appliedAnamneses, appliedAnamnesisNotes, appointmentConfirmations, appointments, authSessions, authUsers, clinicalNotes, clinicClosures, clinicWhatsapp,
  clinicExpenses, clinicInvitations, clinicSiteSlugs, closeDatabase, getDatabase, migrateDatabase, patients, platformAdmins, quotes, signatureTokens, tenants, userTenantMemberships,
} from '@clinicare/db';
import { reactivateTenant } from './admin-commands';
import { app } from './app';
import { closeClinic, closureStatus, CLOSURE_GRACE_DAYS, recordDelivery, reopenClinic } from './clinic-closure';
import { assertClassified, CLINIC_TABLES, eraseOrder, objectKeysOf, readClinicSchema, unclassifiedTables } from './clinic-data-map';
import { exportClinic } from './clinic-export';
import { closedClinic, newClinic, newPatient, removeSeededClinics, seedClinicLevel, seedFull, seedLegacyDocuments, seedWhatsapp, sha, signedIn, storedSecrets } from './clinic-fixtures';
import { checkSiteSlug } from './clinic-site-editor';
import { assertSafeIntegrationDatabase, integration } from './integration-support';
import { runManage } from './manage';
import { exportPatient } from './patient-export';
import * as patientExportModule from './patient-export';
import * as storageModule from './storage';

const ATTACK_NAME = `../../etc/passwd <img src=x onerror=alert(1)>`;
/** Resumos do conteúdo de documentos: a exportação da clínica os entrega de propósito, e não são segredo. */
const CONTENT_HASHES = ['content_hash', 'rendered_pdf_hash', 'original_hash', 'source_docx_hash', 'draft_docx_hash', 'materialized_docx_hash', 'export_hash', 'import_hash', 'candidate_hash', 'export_manifest_hash'];
const ROLLBACK = new Error('rollback');

let clinic: Awaited<ReturnType<typeof newClinic>>;
let neighbor: Awaited<ReturnType<typeof newClinic>>;
let professionalId: string;
let patientId: string;
let attackId: string;
let neighborPatientId: string;
let seeded: Awaited<ReturnType<typeof seedFull>>;
let level: Awaited<ReturnType<typeof seedClinicLevel>>;
let operator: string;
let inactiveOperator: string;
let workdir: string;
/** Clínicas criadas por um teste só, limpas junto no fim. */
const extraTenants: string[] = [];
const adminIds: string[] = [];

const code = (value: string) => expect.objectContaining({ code: value });
const closureRows = (tenantId: string) => getDatabase().select().from(clinicClosures).where(eq(clinicClosures.tenantId, tenantId)).orderBy(clinicClosures.closedAt);
const newOut = () => join(workdir, randomUUID());

/** Uma impressão digital de cada tabela da clínica, para provar que nada dela mudou. */
async function fingerprint(tenantId: string) {
  const result: Record<string, string> = {};
  for (const table of Object.keys(CLINIC_TABLES)) {
    const { rows } = await getDatabase().execute(sql`select md5(coalesce(string_agg(t::text, ',' order by t::text), '')) as hash from ${sql.identifier(table)} t where tenant_id = ${tenantId}`);
    result[table] = (rows[0] as { hash: string }).hash;
  }
  return result;
}

async function filesUnder(root: string) {
  const found = new Map<string, Buffer>();
  for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    found.set(relative(root, path), await readFile(path));
  }
  return found;
}

const json = (files: Map<string, Buffer>, path: string) => JSON.parse(files.get(path)!.toString()) as any;

/** Os links públicos da clínica, todos válidos enquanto ela está ativa. */
async function publicLinks() {
  const db = getDatabase();
  const { tenantId } = clinic;
  const token = () => randomBytes(32).toString('base64url');
  const tokens = { anamnesis: token(), confirmation: token(), quote: token(), invitation: token(), signature: token() };
  await db.update(signatureTokens).set({ tokenHash: sha(tokens.signature), expiresAt: new Date(Date.now() + 86_400_000) }).where(and(eq(signatureTokens.tenantId, tenantId), eq(signatureTokens.participantId, seeded.ids.participant)));
  await db.update(clinicInvitations).set({ linkTokenHash: sha(tokens.invitation), invitedByUserId: clinic.actor.userId }).where(eq(clinicInvitations.tenantId, tenantId));
  await db.insert(appliedAnamneses).values({ tenantId, patientId, followupId: seeded.ids.followup, anamnesisId: seeded.ids.anamnesis, version: 2, titleSnapshot: 'Ficha aberta', schemaSnapshot: { type: 'object', properties: { a: { type: 'string' } } }, requestTokenHash: sha(tokens.anamnesis), requestExpiresAt: new Date(Date.now() + 86_400_000) });
  const appointment = randomUUID(), startsAt = new Date(Date.now() + 5 * 86_400_000);
  await db.insert(appointments).values({ id: appointment, tenantId, patientId, startsAt, endsAt: new Date(startsAt.getTime() + 3_600_000), status: 'planned' });
  await db.insert(appointmentConfirmations).values({ tenantId, appointmentId: appointment, tokenHash: sha(tokens.confirmation), expiresAt: startsAt });
  const [draft] = await db.select().from(quotes).where(and(eq(quotes.tenantId, tenantId), eq(quotes.number, 901)));
  await db.update(quotes).set({ status: 'sent', tokenHash: sha(tokens.quote), sentAt: new Date(), validUntil: '2030-01-01' }).where(eq(quotes.id, draft!.id));
  return [
    `/c/${level.address}`,
    `/public/anamnesis/${tokens.anamnesis}`,
    `/public/appointment-confirmations/${tokens.confirmation}`,
    `/public/quotes/${tokens.quote}`,
    `/public/invitations/${tokens.invitation}`,
    `/public/signatures/${tokens.signature}`,
  ];
}
const statuses = (paths: string[]) => Promise.all(paths.map(async (path) => (await app.request(path, { headers: { 'x-forwarded-for': `198.51.100.${Math.floor(Math.random() * 254) + 1}` } })).status));

integration('encerramento de clínica', () => {
  beforeAll(async () => {
    assertSafeIntegrationDatabase();
    await migrateDatabase();
    workdir = await mkdtemp(join(tmpdir(), 'clinicare-encerramento-'));
    const db = getDatabase();
    clinic = await newClinic('encerra');
    neighbor = await newClinic('vizinha');
    for (const [name, active] of [['operador', true], ['inativo', false]] as const) {
      const email = `integration-${name}-${randomUUID()}@example.test`;
      const [row] = await db.insert(platformAdmins).values({ name, email, passwordHash: 'sem-login', active }).returning({ id: platformAdmins.id });
      adminIds.push(row!.id);
      if (active) operator = email;
      else inactiveOperator = email;
    }
    professionalId = randomUUID();
    await db.insert(authUsers).values({ id: professionalId, name: 'Dra. Profissional', email: `integration-profissional-${professionalId}@example.test`, emailVerified: true });
    await db.insert(userTenantMemberships).values({ userId: professionalId, tenantId: clinic.tenantId, role: 'professional' });
    patientId = await newPatient(clinic.tenantId, 'Joana Titular', { email: 'joana.encerra@example.test', phone: '5585988887777', cpf: '52998224725' });
    attackId = await newPatient(clinic.tenantId, ATTACK_NAME);
    await db.update(patients).set({ deletedAt: new Date(), createdAt: new Date(Date.now() + 1000) }).where(eq(patients.id, attackId));
    neighborPatientId = await newPatient(neighbor.tenantId, 'Pessoa Forasteira', { phone: '5585933334444' });
    seeded = await seedFull(clinic.tenantId, patientId, professionalId, 'alfa');
    level = await seedClinicLevel(clinic.tenantId, professionalId, adminIds[0]!, seeded, 'alfa');
    const other = await seedFull(neighbor.tenantId, neighborPatientId, neighbor.actor.userId, 'forasteiro');
    await seedClinicLevel(neighbor.tenantId, neighbor.actor.userId, adminIds[0]!, other, 'forasteiro');
  }, 120_000);

  afterAll(async () => {
    const ids = [clinic?.tenantId, neighbor?.tenantId, ...extraTenants].filter((id): id is string => !!id);
    await removeSeededClinics(ids);
    const db = getDatabase();
    for (const id of adminIds) await db.delete(platformAdmins).where(eq(platformAdmins.id, id));
    await rm(workdir, { recursive: true, force: true });
    await closeDatabase();
  });

  it('classifica toda tabela da clínica, e uma nova sem classificação é apontada', async () => {
    const schema = await readClinicSchema();
    expect(unclassifiedTables(schema)).toEqual([]);
    await expect(getDatabase().transaction(async (tx) => {
      await tx.execute(sql`create table nova_com_clinica (tenant_id uuid)`);
      await tx.execute(sql`create table nova_sem_clinica (clinica uuid, paciente uuid, foreign key (clinica, paciente) references patients (tenant_id, id))`);
      const changed = await readClinicSchema(tx);
      expect(unclassifiedTables(changed)).toEqual(['nova_com_clinica', 'nova_sem_clinica']);
      expect(() => assertClassified(changed)).toThrow(code('TABLE_UNCLASSIFIED'));
      expect(() => eraseOrder(changed)).toThrow(code('TABLE_UNCLASSIFIED'));
      throw ROLLBACK;
    })).rejects.toBe(ROLLBACK);
  });

  it('ordena o apagamento pelas chaves estrangeiras e recusa um ciclo novo', async () => {
    const schema = await readClinicSchema();
    const order = eraseOrder(schema);
    expect([...order].sort()).toEqual(Object.keys(CLINIC_TABLES).filter((name) => name !== 'clinic_closures').sort());
    for (const key of schema.foreignKeys) {
      if (key.table === key.references || !order.includes(key.table) || !order.includes(key.references)) continue;
      if (key.table === 'applied_documents' && key.columns.includes('current_revision_id')) continue;
      expect([key.table, key.references, order.indexOf(key.table) < order.indexOf(key.references)]).toEqual([key.table, key.references, true]);
    }
    await expect(getDatabase().transaction(async (tx) => {
      await tx.execute(sql`alter table procedures add column ciclo uuid references followup_items (id)`);
      const changed = await readClinicSchema(tx);
      expect(() => eraseOrder(changed)).toThrow(code('FK_CYCLE'));
      throw ROLLBACK;
    })).rejects.toBe(ROLLBACK);
  });

  it('semeia uma linha em cada tabela e lê do catálogo todas as chaves do storage, só as da clínica', async () => {
    // Só neste teste: com a linha, os de encerramento precisariam de um WuzAPI no ar.
    await seedWhatsapp(clinic.tenantId);
    for (const table of Object.keys(CLINIC_TABLES)) {
      if (table === 'clinic_closures') continue;
      const { rows } = await getDatabase().execute(sql`select count(*)::int as total from ${sql.identifier(table)} where tenant_id = ${clinic.tenantId}`);
      expect([table, (rows[0] as { total: number }).total > 0]).toEqual([table, true]);
    }
    await getDatabase().delete(clinicWhatsapp).where(eq(clinicWhatsapp.tenantId, clinic.tenantId));
    const schema = await readClinicSchema();
    const keys = await objectKeysOf(getDatabase(), clinic.tenantId, schema);
    const others = await objectKeysOf(getDatabase(), neighbor.tenantId, schema);
    for (const key of [level.logoKey, level.sitePhotoKey, level.draftKey, level.sourceKey, level.renderedKey, level.queued, seeded.originalKey, seeded.signedKey, seeded.photoKeys.before]) {
      expect(keys.has(key)).toBe(true);
    }
    expect([...keys].filter((key) => others.has(key))).toEqual([]);
  });

  it('só deixa apagar observação de anamnese na transação que nomeia a própria clínica', async () => {
    const [note] = await getDatabase().select().from(appliedAnamnesisNotes).where(eq(appliedAnamnesisNotes.tenantId, clinic.tenantId));
    const attempt = (setting: string | null, action: 'delete' | 'update') => getDatabase().transaction(async (tx) => {
      if (setting) await tx.execute(sql`select set_config('app.purging_clinic', ${setting}, true)`);
      if (action === 'delete') await tx.delete(appliedAnamnesisNotes).where(eq(appliedAnamnesisNotes.id, note!.id));
      else await tx.update(appliedAnamnesisNotes).set({ contentKeyVersion: 2 }).where(eq(appliedAnamnesisNotes.id, note!.id));
      throw ROLLBACK;
    });
    const refused = { cause: expect.objectContaining({ code: '55000' }) };
    await expect(attempt(null, 'delete')).rejects.toMatchObject(refused);
    await expect(attempt(neighbor.tenantId, 'delete')).rejects.toMatchObject(refused);
    await expect(attempt(clinic.tenantId, 'update')).rejects.toMatchObject(refused);
    await expect(attempt(clinic.tenantId, 'delete')).rejects.toBe(ROLLBACK);
  });

  it('mantém reservado o endereço publicado que ficou sem dono', async () => {
    const db = getDatabase();
    const slug = `sem-dono-${randomUUID().slice(0, 8)}`;
    await expect(db.insert(clinicSiteSlugs).values({ slug, tenantId: null }).execute()).rejects.toMatchObject({ cause: expect.objectContaining({ code: '23514' }) });
    await db.insert(clinicSiteSlugs).values({ slug, tenantId: null, publishedAt: new Date() });
    expect(await checkSiteSlug(neighbor.tenantId, slug)).toMatchObject({ available: false, problem: 'taken' });
    await db.delete(clinicSiteSlugs).where(eq(clinicSiteSlugs.slug, slug));
  });

  it('recusa encerrar sem operador válido e não muda nada', async () => {
    const close = (tenantId: string, who: string) => closeClinic({ tenantId, request: 'pedido', operator: who });
    await expect(close(randomUUID(), operator)).rejects.toMatchObject({ code: 'TENANT_NOT_FOUND' });
    await expect(close('nao-e-um-id', operator)).rejects.toMatchObject({ code: 'TENANT_NOT_FOUND' });
    await expect(close(clinic.tenantId, 'ninguem@example.test')).rejects.toMatchObject({ code: 'OPERATOR_INVALID' });
    await expect(close(clinic.tenantId, inactiveOperator)).rejects.toMatchObject({ code: 'OPERATOR_INVALID' });
    await expect(closeClinic({ tenantId: clinic.tenantId, request: '  ', operator })).rejects.toThrow('--request');
    await expect(reopenClinic({ tenantId: clinic.tenantId, operator })).rejects.toMatchObject({ code: 'CLOSURE_REQUIRED' });
    await expect(recordDelivery({ tenantId: clinic.tenantId, reference: 'x', operator })).rejects.toMatchObject({ code: 'CLOSURE_REQUIRED' });
    await expect(exportClinic({ tenantId: clinic.tenantId, out: newOut(), operator })).rejects.toMatchObject({ code: 'CLOSURE_REQUIRED' });
    expect(await closureStatus(clinic.tenantId)).toEqual({ tenantId: clinic.tenantId, clinicName: clinic.name, state: 'ativa', active: true, patients: 2, opportunities: 4 });
    expect(await closureRows(clinic.tenantId)).toEqual([]);
  });

  it('encerrada, a clínica recusa tudo; reaberta, volta; a vizinha não muda', async () => {
    const db = getDatabase();
    const links = await publicLinks();
    const session = await signedIn(clinic.email);
    const neighborSession = await signedIn(neighbor.email);
    const neighborBefore = await fingerprint(neighbor.tenantId);
    expect(await statuses(links)).toEqual(links.map(() => 200));
    expect((await app.request('/api/patients', { headers: session })).status).toBe(200);

    const now = new Date('2026-12-25T12:00:00Z');
    const closed = await closeClinic({ tenantId: clinic.tenantId, request: 'e-mail de 2026-12-24', operator: ` ${operator.toUpperCase()} ` }, now);
    expect(closed.eraseAfter).toEqual(new Date(now.getTime() + CLOSURE_GRACE_DAYS * 86_400_000));
    await expect(closeClinic({ tenantId: clinic.tenantId, request: 'de novo', operator })).rejects.toMatchObject({ code: 'CLOSURE_EXISTS' });

    expect(await db.select().from(authSessions).where(eq(authSessions.userId, clinic.actor.userId))).toEqual([]);
    expect((await app.request('/api/patients', { headers: session })).status).toBe(401);
    const signIn = await app.request('/api/auth/sign-in/email', { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.20' }, body: JSON.stringify({ email: clinic.email, password: 'integration-password-123' }) });
    expect(signIn.status).toBe(401);
    for (const status of await statuses(links)) expect([404, 410]).toContain(status);
    await expect(reactivateTenant(clinic.tenantId)).rejects.toMatchObject({ code: 'TENANT_CLOSING' });
    expect((await db.select({ active: tenants.active }).from(tenants).where(eq(tenants.id, clinic.tenantId)))[0]!.active).toBe(false);
    await expect(recordDelivery({ tenantId: clinic.tenantId, reference: 'x', operator })).rejects.toMatchObject({ code: 'EXPORT_REQUIRED' });

    expect((await app.request('/api/patients', { headers: neighborSession })).status).toBe(200);
    expect(await fingerprint(neighbor.tenantId)).toEqual(neighborBefore);
    expect(await closureStatus(clinic.tenantId, now)).toMatchObject({ state: 'encerrada', active: false, requestReference: 'e-mail de 2026-12-24', pending: ['GRACE_PERIOD', 'EXPORT_REQUIRED', 'DELIVERY_REQUIRED'] });

    await reopenClinic({ tenantId: clinic.tenantId, operator });
    expect(await statuses(links)).toEqual(links.map(() => 200));
    expect((await app.request('/api/patients', { headers: await signedIn(clinic.email) })).status).toBe(200);
    expect((await closureStatus(clinic.tenantId)).state).toBe('ativa');
    expect((await closureRows(clinic.tenantId)).map((row) => !!row.reopenedAt)).toEqual([true]);
  }, 60_000);

  it('exporta numa pasta que abre sem rede, com hashes que conferem, sem segredos nem dados de outra clínica', async () => {
    const zip = await exportPatient(clinic.actor, patientId);
    const archive = new PizZip(new Uint8Array(await new Response(zip!.stream).arrayBuffer()));
    await closeClinic({ tenantId: clinic.tenantId, request: 'e-mail de 2026-12-25', operator });
    const neighborBefore = await fingerprint(neighbor.tenantId);
    const out = newOut();
    const result = await exportClinic({ tenantId: clinic.tenantId, out, operator });
    const files = await filesUnder(out);

    const manifest = json(files, 'manifest.json');
    expect(manifest.arquivos.map((file: any) => file.caminho).sort()).toEqual([...files.keys()].filter((path) => path !== 'manifest.json').sort());
    for (const file of manifest.arquivos) {
      const bytes = files.get(file.caminho)!;
      expect([file.caminho, file.bytes, file.sha256]).toEqual([file.caminho, bytes.byteLength, createHash('sha256').update(bytes).digest('hex')]);
    }
    expect(manifest.arquivosNãoIncluídos).toEqual([]);
    expect(result).toMatchObject({ state: 'exportada', patients: 2, missingFiles: 0, files: manifest.arquivos.length, manifestHash: sha(files.get('manifest.json')!) });

    // Toda ligação de toda página chega a um arquivo do pacote.
    let links = 0;
    for (const [path, content] of files) {
      if (!path.endsWith('.html')) continue;
      const html = content.toString();
      expect(html).not.toMatch(/<script|<img|<link |(src|href)="(https?:|\/\/|\/|\.\.)/i);
      for (const [, href] of html.matchAll(/href="([^"]+)"/g)) {
        links += 1;
        expect([path, href, files.has(relative(out, resolve(out, dirname(path), href!)))]).toEqual([path, href, true]);
      }
    }
    expect(links).toBeGreaterThan(10);

    // Nomes saem saneados: nada escapa da pasta, e o HTML mostra o nome sem executá-lo.
    const folders = [...new Set([...files.keys()].filter((path) => path.startsWith('pacientes/')).map((path) => path.split('/')[1]))].sort();
    expect(folders).toEqual(['0001-joana-titular', '0002-etc-passwd-img-src-x-onerror-alert-1']);
    for (const path of files.keys()) expect(path).not.toContain('..');
    expect(files.get('index.html')!.toString()).toContain('../../etc/passwd &lt;img src=x onerror=alert(1)&gt;</a> <span class="vazio">(arquivado)</span>');

    // A pasta do paciente é o ZIP dele, arquivo por arquivo.
    const folder = 'pacientes/0001-joana-titular/';
    expect([...files.keys()].filter((path) => path.startsWith(folder)).map((path) => path.slice(folder.length)).sort()).toEqual(Object.keys(archive.files).sort());
    for (const name of Object.keys(archive.files)) {
      if (name === 'dados.json' || name === 'resumo.html') continue;
      expect([name, files.get(folder + name)!.equals(Buffer.from(archive.files[name]!.asUint8Array()))]).toEqual([name, true]);
    }
    const { sobre: _a, ...fromZip } = JSON.parse(archive.files['dados.json']!.asText());
    const { sobre: _b, ...fromFolder } = json(files, `${folder}dados.json`);
    expect(fromFolder).toEqual(fromZip);

    const data = json(files, 'clinica/dados.json');
    expect(data.clínica).toMatchObject({ nome: clinic.name, cnpj: '11222333000181', arquivoDaLogo: 'logo.png' });
    expect(files.get('clinica/logo.png')!.equals(Buffer.from(level.logo))).toBe(true);
    expect(data.equipe.map((member: any) => [member.nome, member.papel])).toEqual(expect.arrayContaining([['Admin encerra', 'administrador'], ['Dra. Profissional', 'profissional']]));
    expect(data.equipe.find((member: any) => member.nome === 'Dra. Profissional').registroProfissional).toMatchObject({ conselho: 'CREFITO', uf: 'CE' });
    expect(data.convites).toEqual([expect.objectContaining({ email: 'convidada-alfa@example.test', papel: 'recepção' })]);
    expect(data.procedimentos[0].ficha.map((question: any) => question.pergunta)).toContain('Tem alergia?');
    const model = data.modelosDeContrato.find((item: any) => item.título === 'Modelo alfa');
    const bytesOf = (path: string) => files.get(`clinica/${path}`)!.toString();
    expect(bytesOf(model.rascunho.arquivo)).toBe(Buffer.from(level.draft).toString());
    expect(bytesOf(model.versões[0].arquivoDoModelo)).toBe(Buffer.from(level.source).toString());
    expect(bytesOf(model.versões[0].arquivoEmPdf)).toBe(Buffer.from(level.rendered).toString());
    // A cópia do plano é o mesmo objeto da fonte publicada: entra uma vez.
    expect(data.planos[0].versões[0].contratos[0].arquivo).toBe(model.versões[0].arquivoDoModelo);
    expect(files.get(`clinica/${data.fotosDoSite[0].arquivo}`)!.equals(Buffer.from(level.sitePhoto))).toBe(true);
    expect(data.despesas).toEqual([expect.objectContaining({ descrição: 'Aluguel alfa', motivoDaExclusão: 'Duplicada alfa', valor: { centavos: 120_000, formatado: 'R$ 1.200,00' } })]);
    expect(data.repasses).toEqual([expect.objectContaining({ profissional: 'Dra. Profissional', percentual: '35%' })]);
    expect(data.bloqueiosDaAgenda).toEqual([expect.objectContaining({ título: 'Congresso alfa', profissional: 'clínica toda', das: '08:00', às: '12:00' })]);
    expect(data.pix).toMatchObject({ chave: 'pix-alfa@example.test' });
    expect(data.site).toMatchObject({ título: 'Site alfa', serviços: [{ procedimento: 'Limpeza de Pele alfa', mostraPreço: true }] });
    expect(data.oportunidadesSemPaciente.map((row: any) => row.nome)).toEqual(expect.arrayContaining(['Interessada alfa', 'Terceiro sem vínculo alfa']));
    expect(data.oportunidadesSemPaciente.map((row: any) => row.nome)).not.toContain('Lead alfa');
    expect(data.orçamentosSemPaciente).toEqual([expect.objectContaining({ número: 901, mensagem: 'Segue o orçamento alfa' })]);
    expect(data.açõesDoRadarSemPaciente).toEqual([expect.objectContaining({ tipo: 'orçamento parado' })]);
    expect(data.consentimentosDeInteressados).toEqual([expect.objectContaining({ onde: 'formulário de interesse do site' })]);
    expect(data.revisõesDosDocumentos).toEqual([expect.objectContaining({ paciente: 'pacientes/0001-joana-titular', revisões: [expect.objectContaining({ versão: 1, sha256: sha(seeded.original) }), expect.objectContaining({ versão: 2, sha256: sha(seeded.signed), origem: 'assinatura desenhada na plataforma' })] })]);
    expect(data.assinaturasDoRepresentante[0].assinatura).toMatchObject({ nomeRegistrado: 'Representante Sigiloso', envios: [expect.objectContaining({ textoDeAceite: 'ACEITE DO REPRESENTANTE' })] });
    expect(data.assinaturaDoSistema).toMatchObject({ planos: [expect.objectContaining({ situação: 'ativo' })], pedidosDePlano: [expect.objectContaining({ situação: 'pendente' })] });
    expect(data.auditoria.map((row: any) => row.ação)).toContain('clinic.profile.update');

    const secrets = await storedSecrets(CONTENT_HASHES);
    for (const key of [level.queued, level.logoKey, seeded.originalKey]) secrets.add(key);
    expect(secrets.size).toBeGreaterThan(100);
    const outsiders = ['Forasteir', 'forasteiro', neighbor.name, neighbor.email, neighbor.tenantId, '5585933334444'];
    const everything = [...files.values()].map((content) => content.toString('latin1') + content.toString('utf8')).join('\n');
    expect([...secrets].filter((secret) => everything.includes(secret))).toEqual([]);
    expect(outsiders.filter((value) => everything.includes(value))).toEqual([]);
    expect(await fingerprint(neighbor.tenantId)).toEqual(neighborBefore);

    // O registro do encerramento sobrevive à clínica: só contagens, sem nada de paciente.
    const [row] = (await closureRows(clinic.tenantId)).filter((closure) => !closure.reopenedAt);
    expect(row).toMatchObject({ exportManifestHash: result.manifestHash, exportMissingFiles: [], exportCounts: { patients: 2, missingFiles: 0 } });
    expect((await stat(join(out, 'manifest.json'))).mode & 0o077).toBe(0);
  }, 60_000);

  it('só grava em pasta vazia', async () => {
    const used = newOut();
    await mkdir(used);
    await writeFile(join(used, 'antigo.txt'), 'x');
    await expect(exportClinic({ tenantId: clinic.tenantId, out: used, operator })).rejects.toMatchObject({ code: 'EXPORT_DIR_NOT_EMPTY' });
    await expect(exportClinic({ tenantId: clinic.tenantId, out: join(used, 'antigo.txt'), operator })).rejects.toMatchObject({ code: 'EXPORT_DIR_NOT_EMPTY' });
    expect(await readdir(used)).toEqual(['antigo.txt']);
  });

  it('confirma a entrega, e uma nova exportação pede nova confirmação', async () => {
    await expect(recordDelivery({ tenantId: clinic.tenantId, reference: ' ', operator })).rejects.toThrow('--reference');
    await recordDelivery({ tenantId: clinic.tenantId, reference: 'protocolo 7', operator });
    const status = await closureStatus(clinic.tenantId);
    expect(status).toMatchObject({ state: 'entregue', deliveryReference: 'protocolo 7', pending: ['GRACE_PERIOD'] });
    expect((await closureStatus(clinic.tenantId, new Date(Date.now() + 61 * 86_400_000)) as { pending: string[] }).pending).toEqual([]);
    await exportClinic({ tenantId: clinic.tenantId, out: newOut(), operator });
    expect(await closureStatus(clinic.tenantId)).toMatchObject({ state: 'exportada', deliveredAt: null, deliveryReference: null });
  }, 60_000);

  it('lista o arquivo que falta, e o registro guarda só o tipo e o id', async () => {
    const [keys, out] = [[seeded.photoKeys.before, level.draftKey], newOut()];
    const saved = await Promise.all(keys.map((key) => storageModule.downloadObjectBytes(key)));
    for (const key of keys) await storageModule.deleteObject(key);
    try {
      expect(await exportClinic({ tenantId: clinic.tenantId, out, operator })).toMatchObject({ missingFiles: 2 });
      const files = await filesUnder(out);
      expect(json(files, 'manifest.json').arquivosNãoIncluídos).toEqual([
        expect.stringMatching(/^pacientes\/0001-joana-titular: Foto .*não pôde ser lido/),
        expect.stringMatching(/^clinica: Modelo "Modelo alfa" \(rascunho\)/),
      ]);
      expect(files.get('clinica/arquivos-nao-incluidos.txt')!.toString()).toContain('Modelo "Modelo alfa"');
      expect(files.has('pacientes/0001-joana-titular/arquivos-nao-incluidos.txt')).toBe(true);
      const status = await closureStatus(clinic.tenantId) as { pending: string[]; missingFiles: string[] };
      expect(status.pending).toContain('EXPORT_HAS_GAPS');
      for (const record of status.missingFiles) expect(record).toMatch(/^(foto|contrato|anexo):[0-9a-f-]{36}$/);
    } finally {
      for (const [index, key] of keys.entries()) await storageModule.uploadObjectBytes(key, saved[index]!);
    }
  }, 60_000);

  it('interrompe quando um dado protegido não abre, sem manifesto nem registro', async () => {
    const db = getDatabase();
    const [before] = (await closureRows(clinic.tenantId)).filter((row) => !row.reopenedAt);
    const [note] = await db.select().from(clinicalNotes).where(eq(clinicalNotes.tenantId, clinic.tenantId)).limit(1);
    const [expense] = await db.select().from(clinicExpenses).where(eq(clinicExpenses.tenantId, clinic.tenantId));
    for (const [table, row, column] of [[clinicalNotes, note, 'contentNonce'], [clinicExpenses, expense, 'descriptionNonce']] as const) {
      const good = (row as unknown as Record<string, string>)[column]!;
      // Um nonce errado simula o dado que não abre; o original volta em seguida.
      await db.update(table).set({ [column]: Buffer.alloc(12).toString('base64') } as never).where(eq(table.id, row!.id));
      const out = newOut();
      try {
        await expect(exportClinic({ tenantId: clinic.tenantId, out, operator })).rejects.toMatchObject({ code: 'EXPORT_UNREADABLE_DATA' });
        expect((await filesUnder(out)).has('manifest.json')).toBe(false);
      } finally {
        await db.update(table).set({ [column]: good } as never).where(eq(table.id, row!.id));
      }
    }
    const [after] = (await closureRows(clinic.tenantId)).filter((row) => !row.reopenedAt);
    expect(after).toEqual(before!);
  }, 60_000);

  it('leva no pacote todos os documentos de um contrato com linhas legadas', async () => {
    const own = await closedClinic('legado-no-pacote', { id: adminIds[0]!, email: operator }, { export: false });
    extraTenants.push(own.tenantId);
    const legacy = await seedLegacyDocuments(own.tenantId, own.seeded.ids.cancelledContract, 'pacote');
    const out = newOut();
    expect(await exportClinic({ tenantId: own.tenantId, out, operator })).toMatchObject({ missingFiles: 0 });
    const hashes = [...await filesUnder(out)].filter(([path]) => /^pacientes\/[^/]+\/contratos\//.test(path)).map(([, bytes]) => sha(bytes));
    for (const hash of legacy.hashes) expect(hashes).toContain(hash);
  }, 60_000);

  it('não exporta clínica desbloqueada, nem a que é desbloqueada no meio', async () => {
    const own = await closedClinic('ativa-na-exportacao', { id: adminIds[0]!, email: operator }, { export: false });
    extraTenants.push(own.tenantId);
    const activate = (active: boolean) => getDatabase().update(tenants).set({ active }).where(eq(tenants.id, own.tenantId));
    await activate(true);
    const refused = newOut();
    await expect(exportClinic({ tenantId: own.tenantId, out: refused, operator })).rejects.toMatchObject({ code: 'CLINIC_ACTIVE' });
    await expect(readdir(refused)).rejects.toMatchObject({ code: 'ENOENT' });

    await activate(false);
    const real = storageModule.downloadObjectBytes;
    const spy = spyOn(storageModule, 'downloadObjectBytes').mockImplementation(async (...args) => {
      await activate(true);
      return real(...args);
    });
    try {
      await expect(exportClinic({ tenantId: own.tenantId, out: newOut(), operator })).rejects.toMatchObject({ code: 'CLINIC_ACTIVE' });
    } finally {
      spy.mockRestore();
    }
    expect(await closureStatus(own.tenantId)).toMatchObject({ state: 'encerrada', exportedAt: null });
  }, 60_000);

  it('interrompe quando um paciente some no meio, sem manifesto nem registro', async () => {
    const own = await closedClinic('some-paciente', { id: adminIds[0]!, email: operator }, { export: false });
    extraTenants.push(own.tenantId);
    const spy = spyOn(patientExportModule, 'readPatientExport').mockImplementation(async () => null);
    const out = newOut();
    try {
      await expect(exportClinic({ tenantId: own.tenantId, out, operator })).rejects.toMatchObject({ code: 'EXPORT_CHANGED' });
    } finally {
      spy.mockRestore();
    }
    expect((await filesUnder(out)).has('manifest.json')).toBe(false);
    expect(await closureStatus(own.tenantId)).toMatchObject({ state: 'encerrada', exportedAt: null });
  }, 60_000);

  it('não se reabre depois que o apagamento começou', async () => {
    const db = getDatabase();
    await db.update(clinicClosures).set({ eraseStartedAt: new Date() }).where(and(eq(clinicClosures.tenantId, clinic.tenantId), sql`${clinicClosures.reopenedAt} is null`));
    await expect(reopenClinic({ tenantId: clinic.tenantId, operator })).rejects.toMatchObject({ code: 'ERASE_STARTED' });
    await expect(recordDelivery({ tenantId: clinic.tenantId, reference: 'x', operator })).rejects.toMatchObject({ code: 'ERASE_STARTED' });
    await expect(exportClinic({ tenantId: clinic.tenantId, out: newOut(), operator })).rejects.toMatchObject({ code: 'ERASE_STARTED' });
    await expect(reactivateTenant(clinic.tenantId)).rejects.toMatchObject({ code: 'TENANT_CLOSING' });
    expect((await closureStatus(clinic.tenantId)).state).toBe('apagando');
  });

  it('atende pela CLI, com o código da recusa', async () => {
    expect(await runManage(['tenant', 'closure', '--tenant-id', clinic.tenantId])).toMatchObject({ state: 'apagando' });
    await expect(runManage(['tenant', 'close', '--tenant-id', clinic.tenantId, '--request', 'x', '--operator', operator])).rejects.toMatchObject({ code: 'CLOSURE_EXISTS' });
    const process_ = Bun.spawn(['bun', join(import.meta.dir, 'manage.ts'), 'tenant', 'closure', '--tenant-id', randomUUID()], { env: process.env, stdout: 'pipe', stderr: 'pipe' });
    expect(await process_.exited).toBe(1);
    expect((await new Response(process_.stderr).text()).trim()).toBe('TENANT_NOT_FOUND: Clínica não encontrada.');
  }, 60_000);
});
