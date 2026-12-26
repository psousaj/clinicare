import { afterAll, beforeAll, expect, it } from 'bun:test';
import { createHash } from 'node:crypto';
import { and, asc, eq, inArray } from 'drizzle-orm';
import PizZip from 'pizzip';
import {
  attendances, clinicAuditLog, clinicSubscriptions, closeDatabase, comboItems, combos, contracts, contractVersions, crmOpportunities, crmOpportunityEvents,
  followupContracts, followupInstallments, followupItems, followups, followupSnapshots, getDatabase, migrateDatabase, patients, payments,
  planVersionContracts, planVersionItems, planVersions, plans, procedures, professionals, quotes, recoveryActions, signatureEvents, signatureParticipants,
  signatureProcesses, signatureTokens,
} from '@clinicare/db';
import { LEGAL_VERSION, LEGAL_VERSIONS } from '@clinicare/config/legal';
import { app } from './app';
import type { ClinicSession } from './auth-routes';
import { civilDateOf } from './civil-date';
import {
  addIntegrationMember, assertSafeIntegrationDatabase, cleanupIntegrationClinics, grantIntegrationPlan, integration,
  provisionIntegrationClinic, type IntegrationClinic,
} from './integration-support';
import { exportPatient } from './patient-export';
import { permissionsFor } from './permissions';
import { itemShares } from './session-values';
import { membersWithHistory } from './team-history';

type Headers_ = Record<string, string>;
type Member = Awaited<ReturnType<typeof addIntegrationMember>>;

const tenantIds: string[] = [];
const db = () => getDatabase();
const DAY = 86_400_000;
const TODAY = civilDateOf(new Date());
const day = (offset: number) => new Date(Date.parse(`${TODAY}T00:00:00Z`) + offset * DAY).toISOString().slice(0, 10);
const PIX = { keyType: 'random', key: '123e4567-e12b-12d1-a456-426655440000', merchantName: 'Clinica Orcamento', merchantCity: 'Fortaleza' };

async function call(headers: Headers_, method: string, path: string, body?: unknown) {
  const response = await app.request(path, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const text = await response.text();
  return { status: response.status, body: text.startsWith('{') || text.startsWith('[') ? JSON.parse(text) : null, cache: response.headers.get('cache-control') };
}

async function ok(headers: Headers_, method: string, path: string, body?: unknown, status = method === 'POST' ? 201 : 200) {
  const response = await call(headers, method, path, body);
  expect({ path, status: response.status, body: response.status === status ? undefined : response.body }).toEqual({ path, status, body: undefined });
  return response.body;
}

/** Cada visitante tem o seu endereço, para o limite de um teste não alcançar o outro. */
let visitors = 0;
const visitor = () => ({ 'content-type': 'application/json', 'user-agent': 'Navegador do paciente', 'x-forwarded-for': `198.51.100.${++visitors}` });
const see = (token: string, headers: Headers_ = visitor()) => call(headers, 'GET', `/public/quotes/${token}`);
const accept = (token: string, body: unknown = { fullName: 'Maria das Dores Lima', consent: true, consentVersion: LEGAL_VERSION }, headers: Headers_ = visitor()) =>
  call(headers, 'POST', `/public/quotes/${token}/accept`, body);

async function clinic(label: string) {
  const created = await provisionIntegrationClinic(app, `quotes-${label}`);
  tenantIds.push(created.tenantId);
  await grantIntegrationPlan(created.tenantId, 'pro');
  return created;
}

async function actorOf(own: IntegrationClinic) {
  const me = await ok(own.headers(), 'GET', '/api/auth/me');
  return { tenantId: own.tenantId, userId: me.user.id, permissions: permissionsFor('admin') } as ClinicSession;
}

const newPatient = async (own: IntegrationClinic, fullName: string) => (await ok(own.headers(), 'POST', '/api/patients', { fullName })).id as string;

async function newProcedure(tenantId: string, name: string, priceCents: number, baseSessions: number | null = null) {
  const id = crypto.randomUUID();
  await db().insert(procedures).values({ id, tenantId, name, baseSessions, durationMinutes: 30, priceCents, sessionSchema: { type: 'object', properties: {} } });
  return id;
}

const reprice = (procedureId: string, priceCents: number) => db().update(procedures).set({ priceCents }).where(eq(procedures.id, procedureId));
const quoteRow = async (id: string) => (await db().select().from(quotes).where(eq(quotes.id, id)))[0]!;
const opportunityRow = async (id: string) => (await db().select().from(crmOpportunities).where(eq(crmOpportunities.id, id)))[0]!;
const followupsOf = (patientId: string) => db().select().from(followups).where(eq(followups.patientId, patientId));
const auditsOf = (targetId: string, action: string) => db().select().from(clinicAuditLog).where(and(eq(clinicAuditLog.targetId, targetId), eq(clinicAuditLog.action, action)));
const tokenOf = (url: string) => url.split('/orcamento/')[1]!;

integration('Orçamento online com PostgreSQL', () => {
  let main: IntegrationClinic, other: IntegrationClinic;
  let reception: Member, professional: Member;
  let laser: string, peeling: string;

  beforeAll(async () => {
    assertSafeIntegrationDatabase();
    await migrateDatabase();
    main = await clinic('main');
    other = await clinic('other');
    reception = await addIntegrationMember(app, main.tenantId, 'reception', 'Rita Recepção');
    professional = await addIntegrationMember(app, main.tenantId, 'professional', 'Paula Profissional');
    laser = await newProcedure(main.tenantId, 'Laser', 10_000);
    peeling = await newProcedure(main.tenantId, 'Peeling', 5_000, 2);
  }, 120_000);

  afterAll(async () => {
    if (tenantIds.length) {
      for (const table of [
        quotes, followupInstallments, payments, attendances, signatureEvents, signatureTokens, signatureParticipants, signatureProcesses, followupContracts, followupSnapshots, followupItems, followups, recoveryActions,
        crmOpportunityEvents, crmOpportunities, planVersionContracts, planVersionItems, planVersions, plans, contractVersions, contracts,
        comboItems, combos, procedures,
      ]) {
        await db().delete(table).where(inArray(table.tenantId, tenantIds));
      }
      await cleanupPatients();
      await cleanupIntegrationClinics(tenantIds);
    }
    await closeDatabase();
  }, 60_000);

  const cleanupPatients = () => db().delete(patients).where(inArray(patients.tenantId, tenantIds));

  const draft = (extra: Record<string, unknown> = {}) => ({
    offer: { kind: 'procedures', items: [{ procedureId: laser, sessions: 2 }, { procedureId: peeling, sessions: 2 }] },
    professionalUserId: professional.userId, validUntil: day(30), installments: { count: 2, firstDueOn: day(40) }, ...extra,
  });
  const create = (patientId: string, extra: Record<string, unknown> = {}, headers: Headers_ = reception.headers) =>
    ok(headers, 'POST', '/api/quotes', draft({ patientId, ...extra }));
  const send = async (quoteId: string) => {
    const sent = await ok(reception.headers, 'POST', `/api/quotes/${quoteId}/send`, undefined, 200);
    return { ...sent, token: tokenOf(sent.url) };
  };
  const open = (quoteId: string, body: unknown = {}, headers: Headers_ = reception.headers) => call(headers, 'POST', `/api/quotes/${quoteId}/open`, body);
  const cancel = (quoteId: string) => call(reception.headers, 'POST', `/api/quotes/${quoteId}/cancel`);
  /** Rascunho enviado e aceito. */
  const accepted = async (patientId: string, extra: Record<string, unknown> = {}) => {
    const quote = await create(patientId, extra);
    const { token } = await send(quote.id);
    expect((await accept(token)).status).toBe(200);
    return { id: quote.id as string, opportunityId: quote.opportunityId as string, token };
  };

  it('cria na ficha a oportunidade, rateia o desconto e reaproveita a que está aberta', async () => {
    const patient = await newPatient(main, 'Ana Orçada Souza');
    const quote = await create(patient, { discountCents: 3_000, depositCents: 5_000, message: '  Vale até o fim do mês.  ' });
    expect(quote).toMatchObject({
      number: 1, status: 'draft', expired: false, patientId: patient, professional: { userId: professional.userId, name: 'Paula Profissional' },
      offer: {
        kind: 'procedures', id: null, name: 'Laser, Peeling',
        items: [{ name: 'Laser', sessions: 2, unitPriceCents: 10_000, netCents: 18_000 }, { name: 'Peeling', sessions: 2, unitPriceCents: 5_000, netCents: 9_000 }],
      },
      subtotalCents: 30_000, discountCents: 3_000, discountBy: { userId: reception.userId }, totalCents: 27_000, depositCents: 5_000,
      installments: { count: 2, firstDueOn: day(40), items: [{ dueOn: day(40), amountCents: 11_000 }, {}] },
      message: 'Vale até o fim do mês.', acceptance: null, followupId: null, depositRecorded: false, createdBy: { userId: reception.userId },
    });
    expect((await quoteRow(quote.id)).messageCiphertext).not.toContain('Vale');
    expect(await opportunityRow(quote.opportunityId)).toMatchObject({ stage: 'new', origin: 'manual', patientId: patient, valueCents: 27_000 });

    const second = await create(patient);
    expect(second).toMatchObject({ number: 2, opportunityId: quote.opportunityId, discountCents: 0, discountBy: null });
    const byOpportunity = await ok(reception.headers, 'GET', `/api/quotes?opportunityId=${quote.opportunityId}`);
    expect(byOpportunity.map((row: any) => row.number)).toEqual([2, 1]);
    expect(await ok(reception.headers, 'GET', `/api/quotes?patientId=${patient}`)).toEqual(byOpportunity);
    expect(await ok(other.headers(), 'GET', `/api/quotes?patientId=${patient}`)).toEqual([]);
    for (const query of ['', '?patientId=x', `?patientId=${patient}&opportunityId=${quote.opportunityId}`]) {
      expect((await call(main.headers(), 'GET', `/api/quotes${query}`)).status).toBe(400);
    }
    expect(await membersWithHistory(db(), main.tenantId, [reception.userId, professional.userId])).toEqual(new Set([reception.userId, professional.userId]));

    // Editar o rascunho sem mudar o desconto mantém quem o deu; zerar, apaga.
    const kept = await ok(main.headers(), 'PUT', `/api/quotes/${quote.id}`, draft({ discountCents: 3_000 }));
    expect(kept.discountBy.userId).toBe(reception.userId);
    expect((await ok(main.headers(), 'PUT', `/api/quotes/${quote.id}`, draft())).discountBy).toBeNull();
  });

  it('o cartão criado pela ficha mostra o telefone atual do cadastro', async () => {
    const patient = (await ok(main.headers(), 'POST', '/api/patients', { fullName: 'Tânia Telefone Reis', phone: '85944440000' })).id as string;
    const quote = await ok(reception.headers, 'POST', '/api/quotes', draft({ patientId: patient }));
    expect((await ok(reception.headers, 'GET', `/api/crm/opportunities/${quote.opportunityId}`)).phone).toContain('85944440000');
  });

  it('confere o pedido, o papel e a clínica antes de gravar', async () => {
    const patient = await newPatient(main, 'Vera Validação Lima');
    const post = (body: unknown, headers: Headers_ = reception.headers) => call(headers, 'POST', '/api/quotes', body);
    for (const [change, status, code] of [
      [{}, 400, 'QUOTE_INVALID'],
      [{ patientId: patient, opportunityId: crypto.randomUUID() }, 400, 'QUOTE_INVALID'],
      [{ patientId: patient, offer: { kind: 'procedures', items: [{ procedureId: peeling, sessions: 1 }] } }, 400, 'QUOTE_INVALID'],
      [{ patientId: patient, discountCents: 30_000 }, 400, 'QUOTE_INVALID'],
      [{ patientId: patient, depositCents: 30_001 }, 400, 'QUOTE_INVALID'],
      [{ patientId: patient, validUntil: day(-1) }, 400, 'QUOTE_INVALID'],
      [{ patientId: patient, message: 'x'.repeat(1001) }, 400, 'QUOTE_INVALID'],
      [{ patientId: patient, offer: { kind: 'procedures', items: [{ procedureId: crypto.randomUUID(), sessions: 1 }] } }, 404, undefined],
      [{ patientId: patient, offer: { kind: 'combo', comboId: crypto.randomUUID() } }, 404, undefined],
      [{ patientId: crypto.randomUUID() }, 404, undefined],
      [{ opportunityId: crypto.randomUUID() }, 404, undefined],
    ] as const) {
      const response = await post(draft(change));
      expect({ change, status: response.status, code: response.body?.code }).toEqual({ change, status, code });
    }
    expect((await post(draft({ patientId: patient, professionalUserId: reception.userId }))).status).toBeGreaterThanOrEqual(400);
    expect((await post(draft({ patientId: patient }), professional.headers)).body).toMatchObject({ code: 'CLINIC_PERMISSION_REQUIRED' });
    expect((await call(professional.headers, 'GET', `/api/quotes?patientId=${patient}`)).status).toBe(403);
    expect((await post(draft({ patientId: patient }), other.headers())).status).toBe(404);
    expect(await db().select().from(quotes).where(eq(quotes.tenantId, other.tenantId))).toEqual([]);
    expect(await db().select().from(crmOpportunities).where(eq(crmOpportunities.patientId, patient))).toEqual([]);

    const quote = await create(patient);
    for (const [method, path, body] of [['PUT', '', draft()], ['POST', '/send', undefined], ['POST', '/cancel', undefined], ['POST', '/open', {}]] as const) {
      expect({ path, status: (await call(other.headers(), method, `/api/quotes/${quote.id}${path}`, body)).status }).toEqual({ path, status: 404 });
      expect((await call(professional.headers, method, `/api/quotes/${quote.id}${path}`, body)).status).toBe(403);
    }
    expect((await open(quote.id)).body).toMatchObject({ code: 'QUOTE_NOT_ACCEPTED' });
    expect((await quoteRow(quote.id)).status).toBe('draft');
  });

  it('envia uma fotografia do catálogo, mostra só o necessário e troca o link no reenvio', async () => {
    const card = await ok(reception.headers, 'POST', '/api/crm/opportunities', { name: 'Joana Telefone Silva', phone: '85999990000', origin: 'whatsapp' });
    const laserB = await newProcedure(main.tenantId, 'Laser B', 8_000);
    const offer = { kind: 'procedures', items: [{ procedureId: laserB, sessions: 3 }] };
    const quote = await ok(reception.headers, 'POST', '/api/quotes', draft({ opportunityId: card.id, offer, installments: { count: 1, firstDueOn: day(35) } }));
    expect(quote.patientId).toBeNull();

    const sent = await send(quote.id);
    expect(sent).toMatchObject({ validUntil: day(30), quote: { status: 'sent' } });
    expect(sent.url).toMatch(/\/orcamento\/[A-Za-z0-9_-]{43}$/);
    const stored = await quoteRow(quote.id);
    expect(stored.tokenHash).toBe(createHash('sha256').update(sent.token).digest('hex'));
    expect(JSON.stringify(stored)).not.toContain(sent.token);
    expect((await opportunityRow(card.id)).stage).toBe('quote');
    const board = await ok(reception.headers, 'GET', '/api/crm/opportunities');
    expect(board.columns.find((column: any) => column.stage === 'quote').opportunities.find((item: any) => item.id === card.id).quote)
      .toEqual({ id: quote.id, number: quote.number, status: 'sent', expired: false, totalCents: 24_000 });

    expect((await call(reception.headers, 'PUT', `/api/quotes/${quote.id}`, draft({ offer }))).body).toMatchObject({ code: 'QUOTE_NOT_EDITABLE' });
    const rival = await ok(reception.headers, 'POST', '/api/quotes', draft({ opportunityId: card.id }));
    expect((await call(reception.headers, 'POST', `/api/quotes/${rival.id}/send`)).body).toMatchObject({ code: 'QUOTE_ALREADY_SENT' });

    await reprice(laserB, 99_000);
    const seen = await see(sent.token);
    expect(seen).toMatchObject({ status: 200, cache: 'no-store' });
    expect(seen.body).toEqual({
      clinicName: expect.any(String), logoUrl: null, number: quote.number, patientFirstName: 'Joana', status: 'sent', offerName: 'Laser B',
      items: [{ name: 'Laser B', sessions: 3, unitPriceCents: 8_000, totalCents: 24_000 }],
      subtotalCents: 24_000, discountCents: 0, totalCents: 24_000, depositCents: 0, installments: [{ dueOn: day(35), amountCents: 24_000 }],
      validUntil: day(30), message: null, acceptedAt: null, deposit: null, privacyPath: expect.stringContaining(main.tenantId),
    });
    expect(JSON.stringify(seen.body)).not.toMatch(/85999990000|Silva/);
    // Abrir não aceita.
    expect((await quoteRow(quote.id)).status).toBe('sent');

    // Reenviar não refotografa: o catálogo já mudou e o valor continua o mesmo.
    const again = await send(quote.id);
    expect(again.quote.totalCents).toBe(24_000);
    const unknown = await see('A'.repeat(43));
    const revoked = await see(sent.token);
    expect(unknown).toMatchObject({ status: 404, cache: 'no-store', body: { code: 'QUOTE_LINK_INVALID' } });
    expect(revoked).toEqual(unknown);
    expect(await see('curto')).toEqual(unknown);
    expect((await see(again.token)).status).toBe(200);

    // O radar mostra o valor do orçamento enviado, não a estimativa do cartão.
    await db().update(crmOpportunities).set({ lastMovedAt: new Date(Date.now() - 10 * DAY), valueCents: 1 }).where(eq(crmOpportunities.id, card.id));
    const radar = (await ok(main.headers(), 'GET', '/api/crm/recovery?limit=100')).lists.find((list: any) => list.type === 'stale_quote');
    expect(radar.items.find((item: any) => item.key === `stale_quote:${card.id}`)).toMatchObject({ valueCents: 24_000 });

    await db().update(quotes).set({ validUntil: day(-1) }).where(eq(quotes.id, quote.id));
    expect(await see(again.token)).toEqual(unknown);
    expect(await accept(again.token)).toEqual(unknown);
    expect((await call(reception.headers, 'POST', `/api/quotes/${quote.id}/send`)).body).toMatchObject({ code: 'QUOTE_EXPIRED' });
    expect((await ok(reception.headers, 'GET', `/api/quotes?opportunityId=${card.id}`)).find((row: any) => row.id === quote.id).expired).toBe(true);

    expect((await cancel(quote.id)).body).toMatchObject({ status: 'cancelled' });
    expect((await cancel(quote.id)).status).toBe(200);
    expect(await auditsOf(quote.id, 'quote.cancel')).toHaveLength(1);
    expect(await see(again.token)).toEqual(unknown);
  });

  it('não envia o rascunho cujo catálogo mudou ou sumiu', async () => {
    const patient = await newPatient(main, 'Carla Catálogo Nunes');
    const item = await newProcedure(main.tenantId, 'Drenagem', 4_000);
    const offer = { kind: 'procedures', items: [{ procedureId: item, sessions: 2 }] };
    const quote = await create(patient, { offer });
    await reprice(item, 4_500);
    const refused = await call(reception.headers, 'POST', `/api/quotes/${quote.id}/send`);
    expect(refused).toMatchObject({ status: 409, body: { code: 'QUOTE_CATALOG_CHANGED' } });
    expect((await ok(reception.headers, 'PUT', `/api/quotes/${quote.id}`, draft({ offer }))).totalCents).toBe(9_000);
    await db().update(procedures).set({ active: false }).where(eq(procedures.id, item));
    expect((await call(reception.headers, 'POST', `/api/quotes/${quote.id}/send`)).body).toMatchObject({ code: 'QUOTE_OFFER_UNAVAILABLE' });
    expect(await quoteRow(quote.id)).toMatchObject({ status: 'draft', tokenHash: null });
  });

  it('aceita uma vez, com o nome e o consentimento, e leva a oportunidade para ganha', async () => {
    const patient = await newPatient(main, 'Maria das Dores Lima');
    const quote = await create(patient, { depositCents: 6_000 });
    const { token } = await send(quote.id);
    for (const [body, code] of [
      [{ fullName: 'Maria Lima', consentVersion: LEGAL_VERSION }, 'CONSENT_REQUIRED'],
      [{ fullName: 'Maria Lima', consent: true, consentVersion: '2000-01-01' }, 'CONSENT_VERSION_UNKNOWN'],
      [{ fullName: ' Maria ', consent: true, consentVersion: LEGAL_VERSION }, 'QUOTE_NAME_REQUIRED'],
      [{ consent: true, consentVersion: LEGAL_VERSION }, 'QUOTE_NAME_REQUIRED'],
    ] as const) {
      expect(await accept(token, body)).toMatchObject({ status: 400, body: { code } });
    }
    expect((await quoteRow(quote.id)).status).toBe('sent');

    const [first, second] = await Promise.all([accept(token), accept(token, { fullName: 'Outra Pessoa', consent: true, consentVersion: LEGAL_VERSION })]);
    for (const response of [first, second]) expect(response).toMatchObject({ status: 200, cache: 'no-store', body: { status: 'accepted', deposit: { status: 'pending', pix: null } } });
    expect(first.body.acceptedAt).toBe(second.body.acceptedAt);
    const row = await quoteRow(quote.id);
    expect(row).toMatchObject({ status: 'accepted', consentVersion: LEGAL_VERSION });
    expect(row.acceptanceCiphertext).not.toMatch(/Maria|Outra/);
    expect((await opportunityRow(quote.opportunityId)).stage).toBe('won');
    expect(await db().select().from(crmOpportunityEvents)
      .where(and(eq(crmOpportunityEvents.opportunityId, quote.opportunityId), eq(crmOpportunityEvents.toStage, 'won')))).toMatchObject([{ actorUserId: null, fromStage: 'quote' }]);
    expect(await auditsOf(quote.id, 'quote.accept')).toMatchObject([{ actorUserId: null }]);
    expect(await db().select().from(payments).where(eq(payments.tenantId, main.tenantId))).toEqual([]);

    // O Pix só aparece para quem aceitou, e sem registrar pagamento.
    await ok(main.headers(), 'PUT', '/api/clinic/pix-settings', PIX);
    expect((await see(token)).body.deposit).toMatchObject({ status: 'pending', pix: { amountCents: 6_000, payload: expect.stringContaining(`ORC${quote.number}`) } });
    const today = await ok(reception.headers, 'GET', '/api/dashboard/today');
    expect(today.todo.find((item: any) => item.type === 'accepted_quotes')).toEqual({ type: 'accepted_quotes', count: 1, target: { area: 'opportunities', stage: 'won' } });
    const listed = (await ok(reception.headers, 'GET', `/api/quotes?patientId=${patient}`))[0];
    expect(listed.acceptance).toMatchObject({ consentVersion: LEGAL_VERSION, fullName: expect.stringMatching(/Maria|Outra/) });
    expect((await ok(main.headers(), 'GET', `/api/patients/${patient}/removal`)).records.acceptedQuotes).toBe(1);

    await db().update(quotes).set({ acceptedAt: new Date(Date.now() - 32 * DAY) }).where(eq(quotes.id, quote.id));
    expect((await see(token)).status).toBe(404);
    await cancel(quote.id);
    expect((await ok(main.headers(), 'GET', `/api/patients/${patient}/removal`)).records.acceptedQuotes).toBe(0);
  });

  it('aceite, cancelamento e reenvio ao mesmo tempo nunca deixam um meio-termo', async () => {
    for (let round = 0; round < 3; round++) {
      const patient = await newPatient(main, `Rosa Corrida ${round}`);
      const quote = await create(patient);
      const { token } = await send(quote.id);
      const [response, cancelled] = await Promise.all([accept(token), cancel(quote.id)]);
      expect(cancelled.status).toBe(200);
      const row = await quoteRow(quote.id);
      expect(row.status).toBe('cancelled');
      expect([200, 404]).toContain(response.status);
      expect(row.acceptedAt !== null).toBe(response.status === 200);
      expect((await opportunityRow(quote.opportunityId)).stage === 'won').toBe(response.status === 200);

      const next = await create(patient);
      const link = await send(next.id);
      const [answer, resent] = await Promise.all([accept(link.token), call(reception.headers, 'POST', `/api/quotes/${next.id}/send`)]);
      // Ou o aceite entra e não há o que reenviar, ou o link lido já não vale.
      expect([[200, 409], [404, 200]]).toContainEqual([answer.status, resent.status]);
    }
  }, 60_000);

  it('cancelar dizendo a situação vista não derruba um aceite que chegou antes', async () => {
    const expecting = (quoteId: string, expectedStatus: unknown) => call(reception.headers, 'POST', `/api/quotes/${quoteId}/cancel`, { expectedStatus });
    const changed = { status: 409, body: { code: 'QUOTE_STATUS_CHANGED', error: 'O orçamento mudou de situação. Confira antes de cancelar.' } };
    for (let round = 0; round < 6; round++) {
      const patient = await newPatient(main, `Lia Disputa ${round}`);
      const quote = await create(patient);
      const { token } = await send(quote.id);
      // Alterna quem sai na frente.
      const requests = [() => accept(token), () => expecting(quote.id, 'sent')];
      if (round % 2) requests.reverse();
      const results = await Promise.all(requests.map((request) => request()));
      const [response, cancelled] = round % 2 ? results.reverse() : results;
      const row = await quoteRow(quote.id);
      if (row.status === 'accepted') {
        expect(cancelled).toMatchObject(changed);
        expect(response!.status).toBe(200);
      } else {
        expect([row.status, row.acceptedAt, cancelled!.status, response!.status]).toEqual(['cancelled', null, 200, 404]);
      }
    }

    const patient = await newPatient(main, 'Lia Depois Lima');
    const draftQuote = await create(patient);
    for (const value of ['opened', 'cancelled', 'x', null]) {
      expect(await expecting(draftQuote.id, value)).toMatchObject({ status: 400, body: { code: 'QUOTE_INVALID' } });
    }
    expect(await expecting(draftQuote.id, 'sent')).toMatchObject(changed);
    const sale = await accepted(patient);
    for (const seen of ['draft', 'sent']) expect(await expecting(sale.id, seen)).toMatchObject(changed);
    expect((await quoteRow(sale.id)).status).toBe('accepted');
    expect(await auditsOf(sale.id, 'quote.cancel')).toEqual([]);
    expect(await expecting(sale.id, 'accepted')).toMatchObject({ status: 200, body: { status: 'cancelled' } });
    // Já cancelado continua inofensivo, qualquer que seja a situação vista.
    expect((await expecting(sale.id, 'sent')).status).toBe(200);
    expect(await auditsOf(sale.id, 'quote.cancel')).toHaveLength(1);
  }, 60_000);

  it('a primeira parcela não pode vencer antes da validade, ao salvar nem ao enviar', async () => {
    const patient = await newPatient(main, 'Olga Prazo Reis');
    const early = { installments: { count: 1, firstDueOn: day(29) } };
    const refused = await call(reception.headers, 'POST', '/api/quotes', draft({ patientId: patient, ...early }));
    expect(refused).toMatchObject({ status: 400, body: { code: 'QUOTE_INVALID', error: expect.stringContaining('validade') } });
    const quote = await create(patient, { installments: { count: 1, firstDueOn: day(30) } });
    expect(await call(reception.headers, 'PUT', `/api/quotes/${quote.id}`, draft(early))).toMatchObject({ status: 400, body: { code: 'QUOTE_INVALID' } });
    // Rascunho gravado antes da regra: o envio confere de novo.
    await db().update(quotes).set({ paymentPlan: { count: 1, firstDueOn: day(29), installments: [{ dueOn: day(29), amountCents: 30_000 }] } }).where(eq(quotes.id, quote.id));
    expect(await call(reception.headers, 'POST', `/api/quotes/${quote.id}/send`)).toMatchObject({ status: 400, body: { code: 'QUOTE_INVALID', error: expect.stringContaining('validade') } });
    expect((await quoteRow(quote.id)).status).toBe('draft');
  });

  it('excluir o cartão recusa com orçamento aceito e cancela os que não foram', async () => {
    const remove = (opportunityId: string) => call(reception.headers, 'DELETE', `/api/crm/opportunities/${opportunityId}`);
    const patient = await newPatient(main, 'Iris Cartão Melo');
    const sale = await accepted(patient);
    const unsent = await create(patient, {}, main.headers());
    expect(unsent.opportunityId).not.toBe(sale.opportunityId);
    // O aceito segura o cartão; nada muda.
    expect(await remove(sale.opportunityId)).toMatchObject({ status: 409, body: { code: 'OPPORTUNITY_HAS_ACCEPTED_QUOTE' } });
    expect((await opportunityRow(sale.opportunityId)).deletedAt).toBeNull();
    expect((await quoteRow(sale.id)).status).toBe('accepted');

    const pending = await create(patient);
    const { token } = await send(pending.id);
    expect(pending.opportunityId).toBe(unsent.opportunityId);
    expect((await remove(unsent.opportunityId)).status).toBe(200);
    for (const id of [unsent.id, pending.id]) {
      expect((await quoteRow(id)).status).toBe('cancelled');
      expect((await quoteRow(id)).cancelledAt).not.toBeNull();
    }
    expect((await auditsOf(unsent.opportunityId, 'crm.opportunity.delete'))[0]!.detail).toMatchObject({ cancelledQuotes: 2 });
    expect((await see(token)).status).toBe(404);
    expect((await remove(unsent.opportunityId)).status).toBe(200);
    expect(await auditsOf(unsent.opportunityId, 'crm.opportunity.delete')).toHaveLength(1);

    // Cancelado o aceito, o cartão sai; e o cadastro, sem outro registro, pode ser apagado.
    await cancel(sale.id);
    expect((await remove(sale.opportunityId)).status).toBe(200);
    expect((await call(main.headers(), 'POST', `/api/patients/${patient}/erase`, { confirmName: 'Iris Cartão Melo' })).status).toBe(200);
  });

  it('o orçamento aberto não segura o cartão, e o acompanhamento, o arquivar e a exportação seguem', async () => {
    const patient = await newPatient(main, 'Lara Aberta Pinto');
    const sale = await accepted(patient);
    const opened = (await open(sale.id)).body;
    expect((await call(reception.headers, 'DELETE', `/api/crm/opportunities/${sale.opportunityId}`)).status).toBe(200);
    expect((await quoteRow(sale.id))).toMatchObject({ status: 'opened', followupId: opened.followupId });
    expect((await ok(main.headers(), 'GET', `/api/followups?patientId=${patient}`)).map((row: any) => row.id)).toEqual([opened.followupId]);
    // O link sai do ar junto com o cartão.
    expect((await see(sale.token)).status).toBe(404);
    expect((await ok(main.headers(), 'GET', `/api/patients/${patient}/removal`))).toMatchObject({ action: 'archive', records: { followups: 1, acceptedQuotes: 1 } });
    const exported = await exportPatient(await actorOf(main), patient);
    const zip = new PizZip(new Uint8Array(await new Response(exported!.stream).arrayBuffer()));
    expect(JSON.parse(zip.files['dados.json']!.asText())['orçamentos']).toHaveLength(1);
    await db().update(followups).set({ status: 'completed', completedAt: new Date() }).where(eq(followups.id, opened.followupId));
    await ok(main.headers(), 'POST', `/api/patients/${patient}/archive`, { acceptOpenBalance: true }, 200);
    expect((await quoteRow(sale.id)).status).toBe('opened');
  });

  it('criar o orçamento e excluir o cartão ao mesmo tempo não deixa rascunho invisível', async () => {
    for (let round = 0; round < 8; round++) {
      const card = await ok(reception.headers, 'POST', '/api/crm/opportunities', { name: `Disputa Cartão ${round}`, phone: `8597000${String(round).padStart(4, '0')}`, origin: 'whatsapp' });
      const requests = [
        () => call(reception.headers, 'POST', '/api/quotes', draft({ opportunityId: card.id })),
        () => call(reception.headers, 'DELETE', `/api/crm/opportunities/${card.id}`),
      ];
      if (round % 2) requests.reverse();
      const results = await Promise.all(requests.map((request) => request()));
      const [created, removed] = round % 2 ? results.reverse() : results;
      expect(removed!.status).toBe(200);
      expect([201, 404]).toContain(created!.status);
      const rows = await db().select().from(quotes).where(eq(quotes.opportunityId, card.id));
      expect(rows.map((row) => row.status)).toEqual(created!.status === 201 ? ['cancelled'] : []);
    }
  }, 60_000);

  it('combo fora da vigência não é orçado, enviado nem aberto direto; o orçamento aceito continua abrindo', async () => {
    const patient = await newPatient(main, 'Vigência Alves Costa');
    const combo = await ok(main.headers(), 'POST', '/api/combos', { name: 'Combo de época', priceCents: 9_000, items: [{ procedureId: laser, sessions: 1 }] });
    const offer = { kind: 'combo', comboId: combo.id };
    // Datas como o formulário do catálogo grava: só o dia, em UTC.
    const window = (from: string | null, until: string | null) => db().update(combos)
      .set({ validFrom: from ? new Date(from) : null, validUntil: until ? new Date(until) : null }).where(eq(combos.id, combo.id));
    await window(TODAY, TODAY);
    const quote = await create(patient, { offer });
    for (const [from, until] of [[day(1), day(10)], [day(-10), day(-1)]] as const) {
      await window(from, until);
      expect(await call(reception.headers, 'POST', '/api/quotes', draft({ patientId: patient, offer }))).toMatchObject({ status: 400, body: { code: 'QUOTE_INVALID' } });
      expect(await call(reception.headers, 'PUT', `/api/quotes/${quote.id}`, draft({ offer }))).toMatchObject({ status: 400, body: { code: 'QUOTE_INVALID' } });
      expect(await call(reception.headers, 'POST', `/api/quotes/${quote.id}/send`)).toMatchObject({ status: 409, body: { code: 'QUOTE_OFFER_UNAVAILABLE' } });
      expect(await call(main.headers(), 'POST', '/api/followups', { patientId: patient, offerType: 'combo', offerId: combo.id }))
        .toMatchObject({ status: 409, body: { code: 'COMBO_OUT_OF_VALIDITY', error: 'Este combo está fora da vigência.' } });
    }
    expect(await db().select().from(followups).where(eq(followups.patientId, patient))).toEqual([]);
    // Só o dia conta: o que começa e termina hoje ainda abre.
    await window(TODAY, TODAY);
    const direct = await newPatient(main, 'Direto Alves Costa');
    expect((await call(main.headers(), 'POST', '/api/followups', { patientId: direct, offerType: 'combo', offerId: combo.id })).status).toBe(201);
    await window(day(-1), day(1));
    const { token } = await send(quote.id);
    expect((await quoteRow(quote.id)).status).toBe('sent');
    // Aceito vale o congelado: o combo vencer depois não impede abrir.
    await window(day(-10), day(-1));
    expect((await accept(token)).status).toBe(200);
    expect((await ok(reception.headers, 'POST', `/api/quotes/${quote.id}/open`, {}, 200)).followupId).toBeTruthy();
  });

  it('o aceite exige a versão vigente, porque é o texto vigente que fica gravado', async () => {
    const patient = await newPatient(main, 'Nara Versão Gomes');
    const quote = await create(patient);
    const { token } = await send(quote.id);
    const versions = LEGAL_VERSIONS as unknown as string[];
    versions.unshift('2000-01-01');
    try {
      expect(await accept(token, { fullName: 'Nara Gomes', consent: true, consentVersion: '2000-01-01' }))
        .toMatchObject({ status: 400, body: { code: 'CONSENT_VERSION_UNKNOWN' } });
    } finally {
      versions.shift();
    }
    expect((await quoteRow(quote.id)).status).toBe('sent');
    expect((await accept(token)).status).toBe(200);
  });

  it('o envio confere o perfil de quem atende quando o contrato vai pedi-lo, e diz de quem é', async () => {
    const patient = (await ok(main.headers(), 'POST', '/api/patients', { fullName: 'Rute Contrato Sá', phone: '85955550000' })).id as string;
    const contractId = crypto.randomUUID(), planId = crypto.randomUUID(), versionId = crypto.randomUUID();
    await db().insert(contracts).values({ id: contractId, tenantId: main.tenantId, title: 'Termo em DOCX', kind: 'standard' });
    await db().insert(contractVersions).values({ tenantId: main.tenantId, contractId, version: 1, content: 'Texto', sourceDocxObjectKey: crypto.randomUUID() });
    await db().insert(plans).values({ id: planId, tenantId: main.tenantId, name: 'Plano com DOCX' });
    await db().insert(planVersions).values({ id: versionId, tenantId: main.tenantId, planId, version: 1, priceCents: 20_000 });
    await db().insert(planVersionItems).values({ tenantId: main.tenantId, planVersionId: versionId, procedureId: laser, sessions: 2, procedureName: 'Laser', durationMinutes: 30, priceCents: 10_000, sessionSchema: {} });
    await db().insert(planVersionContracts).values({ tenantId: main.tenantId, planVersionId: versionId, contractId, title: 'Termo em DOCX' });
    const quote = await create(patient, { offer: { kind: 'plan', planId } });
    const refused = await call(reception.headers, 'POST', `/api/quotes/${quote.id}/send`);
    expect(refused).toMatchObject({ status: 409, body: { code: 'PROFESSIONAL_PROFILE_REQUIRED', error: expect.stringContaining('Paula Profissional') } });
    expect((await quoteRow(quote.id)).status).toBe('draft');
    await db().insert(professionals).values({ tenantId: main.tenantId, userId: professional.userId, registrationType: 'CRBM', registrationNumber: '123456', active: true });
    try {
      expect((await send(quote.id)).quote.status).toBe('sent');
    } finally {
      await db().delete(professionals).where(eq(professionals.userId, professional.userId));
    }
  });

  it('o repasse e o relatório do mês contam o preço com desconto', async () => {
    const own = await clinic('commission');
    const headers = own.headers();
    const me = (await actorOf(own)).userId;
    const patient = await newPatient(own, 'Sônia Repasse Dias');
    const procedureId = await newProcedure(own.tenantId, 'Radiofrequência', 10_000);
    const body = { patientId: patient, offer: { kind: 'procedures', items: [{ procedureId, sessions: 2 }] }, discountCents: 5_000, professionalUserId: me, validUntil: day(3), installments: { count: 1, firstDueOn: day(3) } };
    const quote = await ok(headers, 'POST', '/api/quotes', body);
    const link = tokenOf((await ok(headers, 'POST', `/api/quotes/${quote.id}/send`, undefined, 200)).url);
    expect((await accept(link)).status).toBe(200);
    const { followupId } = await ok(headers, 'POST', `/api/quotes/${quote.id}/open`, {}, 200);
    const [item] = await db().select().from(followupItems).where(eq(followupItems.followupId, followupId));
    await ok(headers, 'POST', '/api/attendances', { patientId: patient, followupItemId: item!.id });
    await ok(headers, 'POST', '/api/payments', { followupId, amountCents: 15_000, method: 'pix', idempotencyKey: crypto.randomUUID() });
    await ok(headers, 'PUT', `/api/finance/commission-rates/${me}/2020-01-01`, { basisPoints: 2_000 });

    // Uma de duas sessões de um pacote de R$ 200,00 vendido por R$ 150,00.
    const month = TODAY.slice(0, 7);
    const commissions = await ok(headers, 'GET', `/api/finance/commissions?month=${month}`);
    expect(commissions.totals).toMatchObject([{ userId: me, attendances: 1, valueCents: 7_500, releasedCents: 7_500, commissionCents: 1_500 }]);
    const report = await ok(headers, 'GET', `/api/finance/management-report?month=${month}`);
    expect(report.production.byProfessional).toMatchObject([{ userId: me, attendances: 1, valueCents: 7_500 }]);
    expect(report.production.byService).toMatchObject([{ procedureId, valueCents: 7_500 }]);
  });

  it('abre o acompanhamento uma vez só, com o preço negociado, as parcelas e a entrada', async () => {
    const card = await ok(reception.headers, 'POST', '/api/crm/opportunities', { name: 'Bruna Sem Cadastro', phone: '85988880000', origin: 'instagram' });
    const quote = await ok(reception.headers, 'POST', '/api/quotes', draft({ opportunityId: card.id, discountCents: 1_001, depositCents: 4_000, installments: { count: 3, firstDueOn: day(45) } }));
    const { token } = await send(quote.id);
    expect((await accept(token)).status).toBe(200);
    expect((await open(quote.id)).body).toMatchObject({ code: 'QUOTE_PATIENT_REQUIRED' });
    const converted = await ok(reception.headers, 'POST', `/api/crm/opportunities/${card.id}/convert`, {}, 200);
    const patient = (await opportunityRow(converted.id ?? card.id)).patientId!;

    // Entrada paga por chave já usada em outro pagamento: nada do acompanhamento pode sobrar.
    const stray = crypto.randomUUID();
    await db().insert(followups).values({ id: stray, tenantId: main.tenantId, patientId: patient, offerType: 'procedure', offerId: crypto.randomUUID(), offerNameSnapshot: 'Outro', priceCents: 100 });
    const me = (await actorOf(main)).userId;
    await db().insert(payments).values({ tenantId: main.tenantId, followupId: stray, amountCents: 1, method: 'pix', idempotencyKey: `quote:${quote.id}:deposit`, recordedByUserId: me });
    const deposit = { depositReceived: { method: 'pix', receivedAt: new Date().toISOString() } };
    expect((await open(quote.id, deposit)).status).toBe(409);
    expect(await quoteRow(quote.id)).toMatchObject({ status: 'accepted', followupId: null });
    expect(await followupsOf(patient)).toHaveLength(1);
    await db().delete(payments).where(eq(payments.followupId, stray));
    await db().delete(followups).where(eq(followups.id, stray));
    expect((await open(quote.id, { depositReceived: { method: 'cheque', receivedAt: TODAY } })).body).toMatchObject({ code: 'QUOTE_INVALID' });

    const [first, second] = await Promise.all([open(quote.id, deposit), open(quote.id, deposit, main.headers())]);
    expect([first.status, second.status]).toEqual([200, 200]);
    expect(first.body.followupId).toBe(second.body.followupId);
    expect(first.body).toMatchObject({ status: 'opened', depositRecorded: true, totalCents: 28_999 });
    const [followup, ...rest] = await followupsOf(patient);
    expect(rest).toEqual([]);
    expect(followup).toMatchObject({ id: first.body.followupId, offerType: 'quote', offerId: quote.id, priceCents: 28_999, status: 'active', offerNameSnapshot: 'Laser, Peeling' });
    const installments = await db().select().from(followupInstallments).where(eq(followupInstallments.followupId, followup!.id)).orderBy(asc(followupInstallments.position));
    expect(installments.map((item) => [item.dueOn, item.amountCents])).toEqual([[TODAY, 4_000], [day(45), 8_333], [expect.any(String), 8_333], [expect.any(String), 8_333]]);
    expect(await db().select().from(payments).where(eq(payments.followupId, followup!.id))).toMatchObject([{ amountCents: 4_000, method: 'pix' }]);
    expect(await auditsOf(quote.id, 'quote.open')).toHaveLength(1);

    // O rateio por sessão do repasse parte dos mesmos itens, na mesma ordem.
    const items = await db().select().from(followupItems).where(eq(followupItems.followupId, followup!.id)).orderBy(asc(followupItems.createdAt));
    expect(items.map((item) => [item.procedureName, item.priceCents])).toEqual([['Laser', 10_000], ['Peeling', 5_000]]);
    expect(itemShares(followup!.priceCents, items)).toEqual(first.body.offer.items.map((item: any) => item.netCents));
    expect((await ok(main.headers(), 'GET', `/api/followups?patientId=${patient}`))[0]).toMatchObject({ offerType: 'quote', priceCents: 28_999 });

    expect((await see(token)).body.deposit).toEqual({ status: 'received', pix: null });
    expect((await cancel(quote.id)).body).toMatchObject({ code: 'QUOTE_ALREADY_OPENED' });
    expect((await call(reception.headers, 'POST', `/api/quotes/${quote.id}/send`)).body).toMatchObject({ code: 'QUOTE_NOT_EDITABLE' });
  });

  it('combo e plano abrem com o que foi congelado, e não com o catálogo de agora', async () => {
    // Plano tem contrato a assinar: o paciente precisa de telefone.
    const patient = (await ok(main.headers(), 'POST', '/api/patients', { fullName: 'Dora Pacote Alves', phone: '85977770000' })).id as string;
    const combo = await ok(main.headers(), 'POST', '/api/combos', { name: 'Combo verão', priceCents: 12_000, items: [{ procedureId: laser, sessions: 1 }, { procedureId: peeling, sessions: 2 }] });
    const offer = { kind: 'combo', comboId: combo.id };
    const first = await accepted(patient, { offer });
    const seen = (await see(first.token)).body;
    // Em pacote não há preço por sessão que some o total.
    expect(seen).toMatchObject({ offerName: 'Combo verão', subtotalCents: 12_000 });
    expect(seen.items.map((item: any) => Object.keys(item).sort())).toEqual([['name', 'sessions'], ['name', 'sessions']]);
    await db().update(combos).set({ priceCents: 90_000, name: 'Outro nome' }).where(eq(combos.id, combo.id));
    expect((await open(first.id)).body).toMatchObject({ status: 'opened', totalCents: 12_000 });
    expect((await followupsOf(patient))[0]).toMatchObject({ offerType: 'combo', comboId: combo.id, priceCents: 12_000, offerNameSnapshot: 'Combo verão' });
    const second = await accepted(patient, { offer });
    expect((await open(second.id)).body).toMatchObject({ code: 'QUOTE_OFFER_ALREADY_OPEN' });

    const contractId = crypto.randomUUID(), planId = crypto.randomUUID(), versionId = crypto.randomUUID();
    await db().insert(contracts).values({ id: contractId, tenantId: main.tenantId, title: 'Termo', kind: 'standard' });
    await db().insert(contractVersions).values({ tenantId: main.tenantId, contractId, version: 1, content: 'Texto', renderedPdfObjectKey: crypto.randomUUID(), renderedPdfHash: 'a'.repeat(64), renderedPdfSize: 10, renderedPdfContentType: 'application/pdf' });
    await db().insert(plans).values({ id: planId, tenantId: main.tenantId, name: 'Plano anual' });
    const version = async (id: string, number: number, priceCents: number) => {
      await db().insert(planVersions).values({ id, tenantId: main.tenantId, planId, version: number, priceCents });
      await db().insert(planVersionItems).values({ tenantId: main.tenantId, planVersionId: id, procedureId: laser, sessions: 4, procedureName: 'Laser', durationMinutes: 30, priceCents: 10_000, sessionSchema: {} });
      await db().insert(planVersionContracts).values({ tenantId: main.tenantId, planVersionId: id, contractId, title: 'Termo' });
    };
    await version(versionId, 1, 36_000);
    const plan = await accepted(patient, { offer: { kind: 'plan', planId }, discountCents: 1_000 });
    await version(crypto.randomUUID(), 2, 80_000);
    await db().update(plans).set({ currentVersion: 2 }).where(eq(plans.id, planId));
    expect((await open(plan.id)).body).toMatchObject({ status: 'opened', totalCents: 35_000 });
    const followup = (await followupsOf(patient)).find((row) => row.offerType === 'plan')!;
    expect(followup).toMatchObject({ planId, planVersionId: versionId, priceCents: 35_000, status: 'idle' });
    expect(await db().select().from(followupContracts).where(eq(followupContracts.followupId, followup.id))).toHaveLength(1);

    // Contrato a gerar de DOCX usa o perfil do profissional responsável: sem ele, nada é gravado.
    // O contrato passa a ser DOCX depois do aceite: o envio não tinha o que recusar, a abertura tem.
    const another = (await ok(main.headers(), 'POST', '/api/patients', { fullName: 'Nina Sem Perfil', phone: '85966660000' })).id as string;
    const blocked = await accepted(another, { offer: { kind: 'plan', planId } });
    await db().insert(contractVersions).values({ tenantId: main.tenantId, contractId, version: 2, content: 'Texto', sourceDocxObjectKey: crypto.randomUUID() });
    expect(await open(blocked.id)).toMatchObject({ status: 409, body: { code: 'PROFESSIONAL_PROFILE_REQUIRED', error: expect.stringContaining('Paula Profissional') } });
    expect(await followupsOf(another)).toEqual([]);
    expect((await quoteRow(blocked.id)).status).toBe('accepted');
  });

  it('arquivar cancela o que não foi aceito, e a exportação leva os orçamentos e o aceite', async () => {
    const own = await ok(main.headers(), 'POST', '/api/patients', { fullName: 'Elisa Exportada Ramos' });
    const sale = await accepted(own.id, { message: 'Condição especial' });
    const pending = await create(own.id);
    const { token } = await send(pending.id);
    const idle = await create(own.id);

    const actor = await actorOf(main);
    const exported = await exportPatient(actor, own.id);
    const zip = new PizZip(new Uint8Array(await new Response(exported!.stream).arrayBuffer()));
    const text = zip.files['dados.json']!.asText();
    const data = JSON.parse(text);
    expect(data['orçamentos']).toHaveLength(3);
    expect(data['orçamentos'][0]).toMatchObject({
      situação: 'aceito', mensagem: 'Condição especial', aceite: { nomeDigitado: 'Maria das Dores Lima', navegador: 'Navegador do paciente', versãoDoTexto: LEGAL_VERSION },
    });
    expect(data.consentimentos).toContainEqual(expect.objectContaining({ onde: 'aceite de orçamento', versãoDoTexto: LEGAL_VERSION }));
    expect(text).not.toContain(token);

    await ok(main.headers(), 'POST', `/api/patients/${own.id}/archive`, { acceptOpenBalance: true }, 200);
    expect((await db().select().from(quotes).where(inArray(quotes.id, [sale.id, pending.id, idle.id])).orderBy(asc(quotes.number))).map((row) => row.status))
      .toEqual(['accepted', 'cancelled', 'cancelled']);
    expect((await auditsOf(own.id, 'patient.archive'))[0]!.detail).toMatchObject({ cancelledQuotes: 2 });
    for (const link of [token, sale.token]) expect((await see(link)).status).toBe(404);
    expect((await open(sale.id)).body).toMatchObject({ code: 'PATIENT_ARCHIVED' });
    expect((await call(reception.headers, 'POST', '/api/quotes', draft({ patientId: own.id }))).status).toBeGreaterThanOrEqual(400);
  });

  it('sem o plano, a lista continua legível, só dá para cancelar e o link deixa de abrir', async () => {
    const own = await clinic('plan');
    const headers = own.headers();
    const patient = await newPatient(own, 'Paula Plano Dias');
    const procedureId = await newProcedure(own.tenantId, 'Limpeza', 2_000);
    const me = (await actorOf(own)).userId;
    const body = { patientId: patient, offer: { kind: 'procedures', items: [{ procedureId, sessions: 1 }] }, professionalUserId: me, validUntil: day(3), installments: { count: 1, firstDueOn: day(3) } };
    const quote = await ok(headers, 'POST', '/api/quotes', body);
    const link = tokenOf((await ok(headers, 'POST', `/api/quotes/${quote.id}/send`, undefined, 200)).url);
    expect((await see(link)).status).toBe(200);
    await db().delete(clinicSubscriptions).where(eq(clinicSubscriptions.tenantId, own.tenantId));

    expect(await ok(headers, 'GET', `/api/quotes?patientId=${patient}`)).toMatchObject([{ id: quote.id, status: 'sent' }]);
    for (const [method, path, payload] of [
      ['POST', '/api/quotes', body], ['PUT', `/api/quotes/${quote.id}`, body], ['POST', `/api/quotes/${quote.id}/send`],
      ['POST', `/api/quotes/${quote.id}/open`, {}],
    ] as const) {
      expect({ method, path, ...await call(headers, method, path, payload) }).toMatchObject({ status: 403, body: { code: 'SAAS_CAPABILITY_REQUIRED' } });
    }
    expect(await see(link)).toMatchObject({ status: 404, body: { code: 'QUOTE_LINK_INVALID' } });
    expect((await accept(link)).status).toBe(404);
    expect(await ok(headers, 'POST', `/api/quotes/${quote.id}/cancel`, undefined, 200)).toMatchObject({ status: 'cancelled' });
  });

  it('limita o link por endereço', async () => {
    const headers = visitor();
    for (let request = 0; request < 60; request++) expect((await see('B'.repeat(43), headers)).status).toBe(404);
    expect(await see('B'.repeat(43), headers)).toMatchObject({ status: 429, cache: 'no-store', body: { code: 'RATE_LIMITED' } });
  });
});
