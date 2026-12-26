/**
 * Pacote entregue à clínica que encerra (ADR 0027), numa pasta aberta:
 *
 *   index.html            lista de pacientes, com links
 *   pacientes/0001-nome/  o mesmo conteúdo do ZIP da exportação do paciente
 *   clinica/              o que as pastas dos pacientes não cobrem, com os modelos, a logo e as fotos do site
 *   manifest.json         arquivos, SHA-256 e contagens; escrito por último, então sem ele a pasta está incompleta
 *
 * Cada paciente é lido na própria transação e os arquivos passam um de cada vez pela memória. Como na exportação do
 * paciente, todo objeto do JSON é montado campo a campo: nunca espalhe a linha do banco.
 */
import { createHash } from 'node:crypto';
import { mkdir, readdir, writeFile } from 'node:fs/promises';
import { dirname, resolve, sep } from 'node:path';
import { and, asc, eq, inArray } from 'drizzle-orm';
import {
  anamneses, anamnesisProcedures, anamnesisVersions, appliedDocumentRevisions, appliedDocuments, applicationProducts, authUsers, buildProtectedAad,
  clinicAuditLog, clinicClosures, clinicEntitlements, clinicExpenses, clinicInvitations, clinicMessageTemplates, clinicPixSettings, clinicSitePhotos,
  clinicSites, clinicSiteServices, clinicSiteSlugs, clinicSubscriptions, comboAnamneses, comboItems, combos, contracts, contractVersions, decryptValue,
  eventAnamneses, eventContracts, eventItems, events, followupContracts, followups, getDatabase, patients, planVersionAnamneses, planVersionContracts,
  planVersionItems, planVersions, plans, procedures, procedureVersions, professionalCommissions, professionals, saasFeatures, saasPlanRequests, saasPlans,
  saasSubscriptionEvents, scheduleBlocks, tenants, userTenantMemberships,
} from '@clinicare/db';
import { assertTenantId, ClosureError, lockClosure, openClosure, operatorId } from './clinic-closure';
import { civilDateOf, clinicTimeZone } from './civil-date';
import { logger } from './logger';
import {
  extensionOf, iso, leadRecords, money, patientExportEntries, readPatientExport, readStoredFile, signaturesByContract, slug, translate,
} from './patient-export';
import { renderExportHtml, renderIndexHtml, type ExportData } from './patient-export-html';

/** Cada arquivo passa inteiro pela memória. Aqui é a única cópia que sobra, então o teto é bem maior que o do paciente. */
export const CLINIC_EXPORT_MAX_FILE_BYTES = 500_000_000;

type Database = ReturnType<typeof getDatabase>;
type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];

type ClinicFile = {
  kind: 'contrato' | 'foto';
  /** Só para o registro do encerramento e o log: id no banco, nunca nome nem chave do objeto. */
  recordId: string;
  /** Dentro de `clinica/`, sem a extensão, que sai do conteúdo. */
  base: string;
  description: string;
  objectKey: string;
  expected?: { hash: string | null; size: number | null };
  target: Record<string, unknown>;
  field: string;
};

const ROLES = { admin: 'administrador', professional: 'profissional', reception: 'recepção' };
const SUBSCRIPTION_STATUS = { active: 'ativo', paused: 'pausado', inactive: 'cancelado' };
const REQUEST_STATUS = { pending: 'pendente', approved: 'aprovada', rejected: 'recusada', withdrawn: 'retirada' };
const REVISION_ORIGINS = { initial: 'documento gerado', local_handwritten: 'assinatura desenhada na plataforma', govbr_external: 'assinatura GOV.BR' };
const CONTRACT_KINDS = { standard: 'padrão', procedure: 'de procedimento', combo: 'de combo' };
const EVENT_ITEM_KINDS = { procedure: 'procedimento', combo: 'combo' };
const WEEKDAYS = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];

const clock = (minutes: number | null) => (minutes === null ? null : `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`);
const cents = (value: number | null) => (value === null ? null : money(value));
const groupBy = <T>(rows: T[], key: (row: T) => string) => {
  const groups = new Map<string, T[]>();
  for (const row of rows) groups.set(key(row), [...(groups.get(key(row)) ?? []), row]);
  return groups;
};

/** As perguntas de um formulário, na ordem em que aparecem. */
export function formFields(schema: unknown) {
  const form = (schema ?? {}) as { properties?: Record<string, Record<string, unknown>>; 'x-propertyOrder'?: unknown };
  const properties = form.properties ?? {};
  const order = Array.isArray(form['x-propertyOrder']) ? form['x-propertyOrder'] : [];
  const rank = (key: string) => (order.indexOf(key) + 1 || Number.MAX_SAFE_INTEGER);
  return Object.keys(properties).sort((a, b) => rank(a) - rank(b)).map((key) => {
    const field = properties[key]!;
    const options = (field.items as { enum?: unknown } | undefined)?.enum ?? field.enum;
    return {
      pergunta: typeof field.title === 'string' && field.title.trim() ? field.title : key,
      explicação: typeof field.description === 'string' ? field.description : null,
      opções: Array.isArray(options) ? options.map(String) : null,
    };
  });
}

/** Decifra ou interrompe: um dado que não abre nunca vira um campo vazio. */
function open(tenantId: string, table: string, recordId: string, column: string, ciphertext: string | null, nonce: string | null, keyVersion: number | null) {
  if (ciphertext === null) return null;
  try {
    if (!nonce || !keyVersion) throw new Error('Incomplete encrypted value.');
    return decryptValue({ ciphertext, nonce, keyVersion }, buildProtectedAad(tenantId, table, recordId, column, keyVersion));
  } catch {
    logger.error('clinic_export.unreadable_field', { tenantId, table, recordId, column });
    throw unreadable();
  }
}
const unreadable = () => new ClosureError('EXPORT_UNREADABLE_DATA', 'Um dado protegido não pôde ser lido (o log diz a tabela e o registro). A pasta ficou incompleta.');

/** Tudo o que é da clínica e não sai em nenhuma pasta de paciente. Toda consulta filtra pela clínica. */
async function readClinicData(tx: Transaction, tenantId: string, patientFolders: Map<string, string>) {
  const files: ClinicFile[] = [];
  const counters = new Map<string, number>();
  const pathOfObject = new Map<string, ClinicFile>();
  const addFile = ({ folder, stem, ...file }: Omit<ClinicFile, 'base'> & { folder: 'modelos' | 'site' | null; stem: string }) => {
    const number = (counters.get(`${folder}/${stem}`) ?? 0) + 1;
    counters.set(`${folder}/${stem}`, number);
    // A mesma cópia citada duas vezes (fonte publicada e retrato do plano) entra uma vez.
    const base = pathOfObject.get(file.objectKey)?.base ?? (folder ? `${folder}/${stem}-${number}` : stem);
    const planned = { ...file, base };
    if (!pathOfObject.has(file.objectKey)) pathOfObject.set(file.objectKey, planned);
    files.push(planned);
  };

  const [clinic] = await tx.select().from(tenants).where(eq(tenants.id, tenantId));
  const memberships = await tx.select().from(userTenantMemberships).where(eq(userTenantMemberships.tenantId, tenantId)).orderBy(asc(userTenantMemberships.createdAt), asc(userTenantMemberships.userId));
  const audit = await tx.select().from(clinicAuditLog).where(eq(clinicAuditLog.tenantId, tenantId)).orderBy(asc(clinicAuditLog.createdAt), asc(clinicAuditLog.id));
  const planRequests = await tx.select().from(saasPlanRequests).where(eq(saasPlanRequests.tenantId, tenantId)).orderBy(asc(saasPlanRequests.createdAt));
  // Só as pessoas que os registros desta clínica citam.
  const userIds = [...new Set([...memberships.map((row) => row.userId), ...audit.map((row) => row.actorUserId), ...planRequests.map((row) => row.requestedByUserId)].filter((id): id is string => !!id))];
  const users = new Map(userIds.length
    ? (await tx.select({ id: authUsers.id, name: authUsers.name, email: authUsers.email }).from(authUsers).where(inArray(authUsers.id, userIds))).map((row) => [row.id, row])
    : []);
  const personName = (id: string | null) => (id ? users.get(id)?.name ?? null : null);

  const clinicEntry: Record<string, unknown> = {
    nome: clinic!.name, cnpj: clinic!.cnpj, endereço: clinic!.address, telefone: clinic!.phone, cadastradaEm: iso(clinic!.createdAt), arquivoDaLogo: null,
  };
  if (clinic!.logoObjectKey) addFile({ kind: 'foto', recordId: tenantId, objectKey: clinic!.logoObjectKey, folder: null, stem: 'logo', description: 'Logo da clínica', target: clinicEntry, field: 'arquivoDaLogo' });

  const registrations = await tx.select().from(professionals).where(eq(professionals.tenantId, tenantId));
  const team = memberships.map((row) => {
    const registration = registrations.find((item) => item.userId === row.userId);
    return {
      nome: personName(row.userId), email: users.get(row.userId)?.email ?? null, papel: translate(ROLES, row.role),
      situação: row.active ? 'ativo' : 'inativo', desde: iso(row.createdAt),
      registroProfissional: registration ? { conselho: registration.registrationType, número: registration.registrationNumber, uf: registration.registrationState, ativo: registration.active } : null,
    };
  });
  const invitations = (await tx.select().from(clinicInvitations).where(eq(clinicInvitations.tenantId, tenantId)).orderBy(asc(clinicInvitations.createdAt))).map((row) => ({
    email: open(tenantId, 'clinic_invitations', row.id, 'email', row.emailCiphertext, row.emailNonce, row.emailKeyVersion),
    papel: translate(ROLES, row.role), criadoEm: iso(row.createdAt), expiraEm: iso(row.expiresAt), aceitoEm: iso(row.acceptedAt), revogadoEm: iso(row.revokedAt),
  }));

  // Catálogo
  const procedureRows = await tx.select().from(procedures).where(eq(procedures.tenantId, tenantId)).orderBy(asc(procedures.name), asc(procedures.id));
  const procedureVersionRows = await tx.select().from(procedureVersions).where(eq(procedureVersions.tenantId, tenantId)).orderBy(asc(procedureVersions.version));
  const anamnesisRows = await tx.select().from(anamneses).where(eq(anamneses.tenantId, tenantId)).orderBy(asc(anamneses.title), asc(anamneses.id));
  const anamnesisVersionRows = await tx.select().from(anamnesisVersions).where(eq(anamnesisVersions.tenantId, tenantId)).orderBy(asc(anamnesisVersions.version));
  const comboRows = await tx.select().from(combos).where(eq(combos.tenantId, tenantId)).orderBy(asc(combos.name), asc(combos.id));
  const contractRows = await tx.select().from(contracts).where(eq(contracts.tenantId, tenantId)).orderBy(asc(contracts.title), asc(contracts.id));
  const contractVersionRows = await tx.select().from(contractVersions).where(eq(contractVersions.tenantId, tenantId)).orderBy(asc(contractVersions.version));
  const planRows = await tx.select().from(plans).where(eq(plans.tenantId, tenantId)).orderBy(asc(plans.name), asc(plans.id));
  const planVersionRows = await tx.select().from(planVersions).where(eq(planVersions.tenantId, tenantId)).orderBy(asc(planVersions.version));
  const eventRows = await tx.select().from(events).where(eq(events.tenantId, tenantId)).orderBy(asc(events.name), asc(events.id));

  const nameIn = <T extends { id: string }>(rows: T[], label: (row: T) => string) => {
    const names = new Map(rows.map((row) => [row.id, label(row)]));
    return (id: string | null) => (id ? names.get(id) ?? null : null);
  };
  const procedureName = nameIn(procedureRows, (row) => row.name);
  const anamnesisTitle = nameIn(anamnesisRows, (row) => row.title);
  const comboName = nameIn(comboRows, (row) => row.name);
  const contractTitle = nameIn(contractRows, (row) => row.title);
  const forms = <T extends { anamnesisId: string; required: boolean }>(rows: T[]) => rows.map((row) => ({ anamnese: anamnesisTitle(row.anamnesisId), obrigatória: row.required }));

  const proceduresOfAnamneses = await tx.select().from(anamnesisProcedures).where(eq(anamnesisProcedures.tenantId, tenantId));
  const itemsOfCombos = await tx.select().from(comboItems).where(eq(comboItems.tenantId, tenantId));
  const formsOfCombos = await tx.select().from(comboAnamneses).where(eq(comboAnamneses.tenantId, tenantId));
  const itemsOfPlans = await tx.select().from(planVersionItems).where(eq(planVersionItems.tenantId, tenantId));
  const contractsOfPlans = await tx.select().from(planVersionContracts).where(eq(planVersionContracts.tenantId, tenantId));
  const formsOfPlans = await tx.select().from(planVersionAnamneses).where(eq(planVersionAnamneses.tenantId, tenantId));
  const itemsOfEvents = await tx.select().from(eventItems).where(eq(eventItems.tenantId, tenantId));
  const contractsOfEvents = await tx.select().from(eventContracts).where(eq(eventContracts.tenantId, tenantId));
  const formsOfEvents = await tx.select().from(eventAnamneses).where(eq(eventAnamneses.tenantId, tenantId));

  const contractModels = contractRows.map((contract) => {
    const stem = slug(contract.title);
    const model = (entry: Record<string, unknown>, field: string, objectKey: string | null, what: string, expected?: ClinicFile['expected']) => {
      if (!objectKey) return;
      entry[field] = null;
      addFile({ kind: 'contrato', recordId: contract.id, objectKey, expected, folder: 'modelos', stem, target: entry, field, description: `Modelo "${contract.title}" (${what})` });
    };
    const draft: Record<string, unknown> = {};
    model(draft, 'arquivo', contract.draftDocxObjectKey, 'rascunho', { hash: contract.draftDocxHash, size: contract.draftDocxSize });
    return {
      título: contract.title, tipo: translate(CONTRACT_KINDS, contract.kind), procedimento: procedureName(contract.procedureId), combo: comboName(contract.comboId),
      ativo: contract.active, versãoAtual: contract.currentVersion,
      ...(contract.draftDocxObjectKey ? { rascunho: draft } : {}),
      versões: contractVersionRows.filter((row) => row.contractId === contract.id).map((row) => {
        const entry: Record<string, unknown> = { versão: row.version, criadaEm: iso(row.createdAt), texto: row.content };
        model(entry, 'arquivoDoModelo', row.sourceDocxObjectKey, `versão ${row.version}`, { hash: row.sourceDocxHash, size: row.sourceDocxSize });
        model(entry, 'arquivoOriginal', row.sourceObjectKey, `original da versão ${row.version}`);
        model(entry, 'arquivoEmPdf', row.renderedPdfObjectKey, `PDF da versão ${row.version}`, { hash: row.renderedPdfHash, size: row.renderedPdfSize });
        return entry;
      }),
    };
  });

  const planList = planRows.map((plan) => ({
    nome: plan.name, descrição: plan.description, ativo: plan.active,
    versões: planVersionRows.filter((version) => version.planId === plan.id).map((version) => ({
      versão: version.version, preço: money(version.priceCents), duraçãoEmDias: version.durationDays, validadeEmDias: version.validityDays, criadaEm: iso(version.createdAt),
      itens: itemsOfPlans.filter((item) => item.planVersionId === version.id).map((item) => ({
        procedimento: item.procedureName, combo: item.comboName, sessões: item.sessions, minutos: item.durationMinutes, preço: money(item.priceCents),
      })),
      contratos: contractsOfPlans.filter((item) => item.planVersionId === version.id).map((item) => {
        const entry: Record<string, unknown> = { título: item.title, versão: item.contractVersion };
        if (item.sourceObjectKey) {
          entry.arquivo = null;
          addFile({ kind: 'contrato', recordId: version.id, objectKey: item.sourceObjectKey, folder: 'modelos', stem: slug(item.title), target: entry, field: 'arquivo', description: `Contrato "${item.title}" do plano "${plan.name}"` });
        }
        return entry;
      }),
      anamneses: forms(formsOfPlans.filter((item) => item.planVersionId === version.id)),
    })),
  }));

  // Operação
  const expenses = (await tx.select().from(clinicExpenses).where(eq(clinicExpenses.tenantId, tenantId)).orderBy(asc(clinicExpenses.dueOn), asc(clinicExpenses.createdAt))).map((row) => ({
    descrição: open(tenantId, 'clinic_expenses', row.id, 'description', row.descriptionCiphertext, row.descriptionNonce, row.descriptionKeyVersion),
    categoria: row.category, valor: money(row.amountCents), vencimento: row.dueOn, pagoEm: row.paidOn, excluídaEm: iso(row.deletedAt),
    motivoDaExclusão: open(tenantId, 'clinic_expenses', row.id, 'deletion_reason', row.deletionReasonCiphertext, row.deletionReasonNonce, row.deletionReasonKeyVersion),
    registradaEm: iso(row.createdAt),
  }));
  const commissions = (await tx.select().from(professionalCommissions).where(eq(professionalCommissions.tenantId, tenantId)).orderBy(asc(professionalCommissions.startsOn))).map((row) => ({
    profissional: personName(row.userId), percentual: `${(row.basisPoints / 100).toLocaleString('pt-BR')}%`, desde: row.startsOn, registradoEm: iso(row.createdAt),
  }));
  const blocks = (await tx.select().from(scheduleBlocks).where(eq(scheduleBlocks.tenantId, tenantId)).orderBy(asc(scheduleBlocks.startsOn), asc(scheduleBlocks.createdAt))).map((row) => ({
    título: open(tenantId, 'schedule_blocks', row.id, 'title', row.titleCiphertext, row.titleNonce, row.titleKeyVersion),
    profissional: row.professionalUserId ? personName(row.professionalUserId) : 'clínica toda',
    começaEm: row.startsOn, terminaEm: row.endsOn, diasDaSemana: row.weekdays?.map((day) => WEEKDAYS[day] ?? String(day)) ?? null,
    das: clock(row.startMinute), às: clock(row.endMinute), registradoEm: iso(row.createdAt),
  }));
  const messages = (await tx.select().from(clinicMessageTemplates).where(eq(clinicMessageTemplates.tenantId, tenantId)).orderBy(asc(clinicMessageTemplates.kind)))
    .map((row) => ({ tipo: row.kind, texto: row.body, atualizadaEm: iso(row.updatedAt) }));
  const [pixRow] = await tx.select().from(clinicPixSettings).where(eq(clinicPixSettings.tenantId, tenantId));
  const pix = pixRow ? {
    tipoDeChave: pixRow.keyType, chave: open(tenantId, 'clinic_pix_settings', tenantId, 'key', pixRow.keyCiphertext, pixRow.keyNonce, pixRow.keyKeyVersion),
    nomeDoRecebedor: pixRow.merchantName, cidade: pixRow.merchantCity,
  } : null;

  // Site
  const [site] = await tx.select().from(clinicSites).where(eq(clinicSites.tenantId, tenantId));
  const services = await tx.select().from(clinicSiteServices).where(eq(clinicSiteServices.tenantId, tenantId)).orderBy(asc(clinicSiteServices.position));
  const sitePhotos = (await tx.select().from(clinicSitePhotos).where(eq(clinicSitePhotos.tenantId, tenantId)).orderBy(asc(clinicSitePhotos.position))).map((row) => {
    const entry: Record<string, unknown> = { descrição: row.alt, arquivo: null };
    addFile({ kind: 'foto', recordId: row.id, objectKey: row.objectKey, folder: 'site', stem: 'foto', target: entry, field: 'arquivo', description: `Foto ${row.position + 1} do site` });
    return entry;
  });
  const addresses = (await tx.select().from(clinicSiteSlugs).where(eq(clinicSiteSlugs.tenantId, tenantId)).orderBy(asc(clinicSiteSlugs.createdAt)))
    .map((row) => ({ endereço: row.slug, publicadoEm: iso(row.publishedAt) }));

  // Documentos aplicados: os resumos de todas as revisões e a parte do representante nas assinaturas.
  const applied = await tx.select({ id: followupContracts.id, title: followupContracts.titleSnapshot, patientId: followups.patientId, createdAt: followupContracts.createdAt })
    .from(followupContracts)
    .innerJoin(followups, and(eq(followups.tenantId, followupContracts.tenantId), eq(followups.id, followupContracts.followupId)))
    .where(eq(followupContracts.tenantId, tenantId)).orderBy(asc(followupContracts.createdAt), asc(followupContracts.id));
  const revisions = await tx.select({
    contractId: appliedDocuments.followupContractId, version: appliedDocumentRevisions.version, origin: appliedDocumentRevisions.origin,
    hash: appliedDocumentRevisions.contentHash, size: appliedDocumentRevisions.contentSize, createdAt: appliedDocumentRevisions.createdAt,
  }).from(appliedDocumentRevisions)
    .innerJoin(appliedDocuments, and(eq(appliedDocuments.tenantId, appliedDocumentRevisions.tenantId), eq(appliedDocuments.id, appliedDocumentRevisions.documentId)))
    .where(eq(appliedDocumentRevisions.tenantId, tenantId)).orderBy(asc(appliedDocumentRevisions.version));
  const revisionsOfContract = groupBy(revisions, (row) => row.contractId);
  const representative = await signaturesByContract({ tx, tenantId }, applied.map((row) => row.id), 'professional');
  const about = (row: (typeof applied)[number]) => ({ paciente: patientFolders.get(row.patientId) ?? null, contrato: row.title, aplicadoEm: iso(row.createdAt) });

  // Assinatura do sistema
  const planName = new Map((await tx.select().from(saasPlans)).map((row) => [row.id, row.name]));
  const featureName = new Map((await tx.select().from(saasFeatures)).map((row) => [row.id, row.name]));
  const plan = (id: string | null) => (id ? planName.get(id) ?? id : null);
  const subscriptions = (await tx.select().from(clinicSubscriptions).where(eq(clinicSubscriptions.tenantId, tenantId)).orderBy(asc(clinicSubscriptions.startedAt)))
    .map((row) => ({ plano: plan(row.planId), situação: translate(SUBSCRIPTION_STATUS, row.status), início: iso(row.startedAt), fim: iso(row.endedAt) }));
  const changes = (await tx.select().from(saasSubscriptionEvents).where(eq(saasSubscriptionEvents.tenantId, tenantId)).orderBy(asc(saasSubscriptionEvents.occurredAt))).map((row) => ({
    ocorridaEm: iso(row.occurredAt), dePlano: plan(row.fromPlanId), paraPlano: plan(row.toPlanId),
    deSituação: translate(SUBSCRIPTION_STATUS, row.fromStatus), paraSituação: translate(SUBSCRIPTION_STATUS, row.toStatus),
  }));
  // Exceções comerciais e pedidos de plano, sem as anotações internas da plataforma.
  const entitlements = (await tx.select().from(clinicEntitlements).where(eq(clinicEntitlements.tenantId, tenantId)))
    .map((row) => ({ funcionalidade: featureName.get(row.featureId) ?? row.featureId, tipo: row.mode === 'grant' ? 'liberada' : 'bloqueada', válidaAté: iso(row.expiresAt), criadaEm: iso(row.createdAt) }));

  const data = {
    clínica: clinicEntry,
    equipe: team,
    convites: invitations,
    procedimentos: procedureRows.map((row) => ({
      nome: row.name, descrição: row.description, ativo: row.active, preço: cents(row.priceCents), duraçãoEmMinutos: row.durationMinutes, sessões: row.baseSessions,
      avulso: row.standalone, retornoEmDias: row.returnIntervalDays, versãoAtual: row.currentVersion,
      versões: procedureVersionRows.filter((version) => version.procedureId === row.id).map((version) => ({ versão: version.version, criadaEm: iso(version.createdAt), ficha: formFields(version.sessionSchema) })),
      ficha: formFields(row.sessionSchema),
    })),
    anamneses: anamnesisRows.map((row) => ({
      título: row.title, descrição: row.description, ativa: row.active, obrigatória: row.requiredByDefault, validadeEmMeses: row.validityMonths, versãoAtual: row.currentVersion,
      procedimentos: proceduresOfAnamneses.filter((item) => item.anamnesisId === row.id).map((item) => ({ procedimento: procedureName(item.procedureId), obrigatória: item.required })),
      versões: anamnesisVersionRows.filter((version) => version.anamnesisId === row.id).map((version) => ({ versão: version.version, criadaEm: iso(version.createdAt), perguntas: formFields(version.schema) })),
    })),
    combos: comboRows.map((row) => ({
      nome: row.name, descrição: row.description, ativo: row.active, preço: money(row.priceCents), preçoPromocional: cents(row.promotionalPriceCents),
      válidoDe: iso(row.validFrom), válidoAté: iso(row.validUntil),
      itens: itemsOfCombos.filter((item) => item.comboId === row.id).map((item) => ({ procedimento: procedureName(item.procedureId), sessões: item.sessions, preçoDaSessão: cents(item.priceOverrideCents) })),
      anamneses: forms(formsOfCombos.filter((item) => item.comboId === row.id)),
    })),
    modelosDeContrato: contractModels,
    planos: planList,
    eventos: eventRows.map((row) => ({
      nome: row.name, descrição: row.description, data: row.eventDate, ativo: row.active,
      itens: itemsOfEvents.filter((item) => item.eventId === row.id).map((item) => ({ tipo: translate(EVENT_ITEM_KINDS, item.kind), nome: item.procedureId ? procedureName(item.procedureId) : comboName(item.comboId), sessões: item.sessions })),
      contratos: contractsOfEvents.filter((item) => item.eventId === row.id).map((item) => ({ título: item.title, modelo: contractTitle(item.contractId) })),
      anamneses: forms(formsOfEvents.filter((item) => item.eventId === row.id)),
    })),
    produtosDeAplicação: (await tx.select().from(applicationProducts).where(eq(applicationProducts.tenantId, tenantId)).orderBy(asc(applicationProducts.name)))
      .map((row) => ({ nome: row.name, unidade: row.unit, ativo: row.active })),
    despesas: expenses,
    repasses: commissions,
    bloqueiosDaAgenda: blocks,
    mensagens: messages,
    pix,
    site: site ? {
      endereço: site.slug, publicado: site.published, título: site.title, descrição: site.description, sobre: site.about, tema: site.theme,
      horários: site.hours, endereçoDaClínica: site.address, instagram: site.instagram, whatsapp: site.whatsapp,
      serviços: services.map((row) => ({ procedimento: procedureName(row.procedureId), mostraPreço: row.showPrice })),
    } : null,
    endereçosDoSite: addresses,
    fotosDoSite: sitePhotos,
    ...(await leadRecords(tx, tenantId)),
    revisõesDosDocumentos: applied.filter((row) => revisionsOfContract.has(row.id)).map((row) => ({
      ...about(row),
      revisões: revisionsOfContract.get(row.id)!.map((revision) => ({
        versão: revision.version, origem: translate(REVISION_ORIGINS, revision.origin), sha256: revision.hash, tamanhoEmBytes: revision.size, registradaEm: iso(revision.createdAt),
      })),
    })),
    assinaturasDoRepresentante: applied.filter((row) => representative.has(row.id)).map((row) => ({ ...about(row), assinatura: representative.get(row.id) })),
    assinaturaDoSistema: {
      planos: subscriptions, mudanças: changes, exceções: entitlements,
      pedidosDePlano: planRequests.map((row) => ({ plano: plan(row.requestedPlanId), situação: translate(REQUEST_STATUS, row.status), pedidoPor: personName(row.requestedByUserId), pedidoEm: iso(row.createdAt), resolvidoEm: iso(row.resolvedAt) })),
    },
    auditoria: audit.map((row) => ({ quando: iso(row.createdAt), quem: personName(row.actorUserId), ação: row.action, sobre: row.targetType, detalhe: row.detail })),
  };
  return { data, files };
}

// Pasta

const notEmpty = () => new ClosureError('EXPORT_DIR_NOT_EMPTY', 'A pasta de --out precisa estar vazia (ou não existir).');

async function prepareDirectory(path: string) {
  try {
    if ((await readdir(path)).length) throw notEmpty();
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === 'ENOTDIR') throw notEmpty();
    if (code !== 'ENOENT') throw error;
    await mkdir(path, { recursive: true, mode: 0o700 });
  }
}

function createPackage(root: string) {
  const files: Array<{ caminho: string; bytes: number; sha256: string }> = [];
  return {
    files,
    async write(path: string, data: Uint8Array | string) {
      const target = resolve(root, path);
      // Os nomes já saem saneados; isto só garante que nada escreve fora da pasta.
      if (!target.startsWith(`${root}${sep}`)) throw new Error('Caminho fora do pacote.');
      const bytes = typeof data === 'string' ? Buffer.from(data) : data;
      await mkdir(dirname(target), { recursive: true, mode: 0o700 });
      await writeFile(target, bytes, { flag: 'wx', mode: 0o600 });
      files.push({ caminho: path, bytes: bytes.byteLength, sha256: createHash('sha256').update(bytes).digest('hex') });
    },
  };
}

export async function exportClinic(input: { tenantId: string; out: string; operator: string }) {
  const { tenantId } = input;
  assertTenantId(tenantId);
  if (!input.out.trim()) throw new Error('Informe --out.');
  const out = resolve(input.out);
  const database = getDatabase();
  const adminId = await operatorId(database, input.operator);
  const [clinic] = await database.select({ name: tenants.name, active: tenants.active }).from(tenants).where(eq(tenants.id, tenantId));
  const closure = await openClosure(database, tenantId);
  if (closure?.eraseStartedAt) throw new ClosureError('ERASE_STARTED', 'O apagamento desta clínica já começou.');
  if (!clinic) throw new ClosureError('TENANT_NOT_FOUND', 'Clínica não encontrada.');
  if (!closure) throw new ClosureError('CLOSURE_REQUIRED', 'A clínica não está encerrada. Use `manage tenant close` antes.');
  // Desbloqueada, a clínica pode gravar depois da cópia.
  const unblocked = () => new ClosureError('CLINIC_ACTIVE', 'A clínica está desbloqueada: a cópia não vale como entrega. Bloqueie, exporte e entregue de novo.');
  if (clinic.active) throw unblocked();
  await prepareDirectory(out);

  const pack = createPackage(out);
  const generatedAt = new Date();
  /** Com a descrição, para o pacote; sem dado de paciente, para o registro do encerramento (que sobrevive a ele). */
  const missing: Array<{ description: string; record: string }> = [];
  const rows = await database.select({ id: patients.id, fullName: patients.fullName, deletedAt: patients.deletedAt }).from(patients)
    .where(eq(patients.tenantId, tenantId)).orderBy(asc(patients.createdAt), asc(patients.id));
  const listed = rows.map((row, index) => ({ ...row, folder: `pacientes/${String(index + 1).padStart(4, '0')}-${slug(row.fullName)}` }));

  for (const patient of listed) {
    const snapshot = await readPatientExport({ tenantId, userId: adminId }, patient.id).catch((error) => {
      if ((error as { code?: string }).code === 'PATIENT_EXPORT_UNREADABLE_DATA') throw unreadable();
      throw error;
    });
    if (!snapshot) throw new ClosureError('EXPORT_CHANGED', 'Um paciente deixou de existir durante a exportação. A pasta ficou incompleta: exporte de novo numa pasta vazia.');
    for await (const entry of patientExportEntries(tenantId, snapshot, {
      maxFileBytes: CLINIC_EXPORT_MAX_FILE_BYTES,
      onMissing: (file) => missing.push({ description: `${patient.folder}: ${file.description}`, record: `${file.kind}:${file.recordId}` }),
    })) await pack.write(`${patient.folder}/${entry.name}`, entry.data);
  }

  const { data, files } = await database.transaction(
    (tx) => readClinicData(tx, tenantId, new Map(listed.map((patient) => [patient.id, patient.folder]))),
    { isolationLevel: 'repeatable read', accessMode: 'read only' },
  );
  const written = new Map<string, string | null>();
  const unavailable: string[] = [];
  for (const file of files) {
    if (!written.has(file.objectKey)) {
      let bytes: Uint8Array | null = null;
      try {
        bytes = await readStoredFile(file, CLINIC_EXPORT_MAX_FILE_BYTES);
      } catch (error) {
        const errorName = error instanceof Error ? error.name : 'UnknownError';
        logger.warn('clinic_export.file_unavailable', { tenantId, kind: file.kind, recordId: file.recordId, errorName });
        const reason = errorName === 'ObjectTooLarge' ? `passa de ${CLINIC_EXPORT_MAX_FILE_BYTES / 1_000_000} MB` : 'não pôde ser lido';
        unavailable.push(`- ${file.description} (${reason})`);
        missing.push({ description: `clinica: ${file.description} (${reason})`, record: `${file.kind}:${file.recordId}` });
      }
      // A escrita fica fora do `try`: disco cheio ou sem permissão interrompe, e não vira arquivo faltando.
      const name = bytes ? `${file.base}.${extensionOf(file.kind, bytes)}` : null;
      if (name) await pack.write(`clinica/${name}`, bytes!);
      written.set(file.objectKey, name);
    }
    const name = written.get(file.objectKey);
    if (name) file.target[file.field] = name;
    else file.target.avisoSobreArquivo = 'Um arquivo deste registro não foi incluído. Veja arquivos-nao-incluidos.txt.';
  }
  const clinicData: ExportData = {
    sobre: {
      geradoEm: generatedAt.toISOString(),
      fusoHorário: clinicTimeZone(),
      observações: [
        'Datas e horas do arquivo dados.json estão no padrão ISO 8601, em UTC. Valores em dinheiro aparecem em centavos e formatados.',
        'Os dados de cada paciente estão na pasta dele, em pacientes/.',
        'Dos documentos aplicados vão como arquivo o original e a versão assinada mais recente. Revisões intermediárias, documentos devolvidos pelo GOV.BR que não foram aceitos, prévias e imagens de assinatura avulsas não vão como arquivo: deles constam só os registros.',
      ],
    },
    ...data,
    clínica: data.clínica as ExportData['clínica'],
  };
  if (unavailable.length) await pack.write('clinica/arquivos-nao-incluidos.txt', ['Arquivos que não entraram nesta cópia:', '', ...unavailable, ''].join('\r\n'));
  await pack.write('clinica/dados.json', `${JSON.stringify(clinicData, null, 2)}\n`);
  await pack.write('clinica/resumo.html', renderExportHtml(clinicData, `Dados da clínica ${clinic.name}`));
  await pack.write('index.html', renderIndexHtml({
    clinic: clinic.name,
    generatedAt: civilDateOf(generatedAt).split('-').reverse().join('/'),
    patients: listed.map((patient) => ({ name: patient.fullName, path: `${patient.folder}/resumo.html`, archived: !!patient.deletedAt })),
  }));

  const counts = {
    patients: listed.length,
    files: pack.files.length,
    bytes: pack.files.reduce((total, file) => total + file.bytes, 0),
    missingFiles: missing.length,
  };
  const manifest = Buffer.from(`${JSON.stringify({
    geradoEm: generatedAt.toISOString(), clínica: clinic.name, contagens: { pacientes: counts.patients, arquivos: counts.files, bytes: counts.bytes },
    arquivosNãoIncluídos: missing.map((file) => file.description), arquivos: pack.files,
  }, null, 2)}\n`);
  await writeFile(resolve(out, 'manifest.json'), manifest, { flag: 'wx', mode: 0o600 });
  const manifestHash = createHash('sha256').update(manifest).digest('hex');

  // Uma nova exportação pede uma nova confirmação de entrega: a anterior era de outro pacote.
  await database.transaction(async (tx) => {
    const current = await lockClosure(tx, tenantId);
    if (current.closure?.id !== closure.id || current.closure.eraseStartedAt) throw new ClosureError('CLOSURE_REQUIRED', 'A clínica foi reaberta ou o apagamento começou durante a exportação: esta pasta não vale como entrega.');
    if (current.clinic?.active) throw unblocked();
    await tx.update(clinicClosures).set({
      exportedAt: new Date(), exportedByAdminId: adminId, exportManifestHash: manifestHash, exportCounts: counts, exportMissingFiles: missing.map((file) => file.record),
      deliveredAt: null, deliveryReference: null, deliveredByAdminId: null,
    }).where(eq(clinicClosures.id, closure.id));
  });
  return { tenantId, clinicName: clinic.name, state: 'exportada' as const, out, manifestHash, ...counts };
}
