import { afterAll, beforeAll, expect, it, spyOn } from 'bun:test';
import { LEGAL_VERSION } from '@clinicare/config/legal';
import { randomUUID } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import PizZip from 'pizzip';
import {
  appointments, attendances, authUsers, clinicAuditLog, closeDatabase, getDatabase, migrateDatabase, patients, signatureRevisions,
  userTenantMemberships,
} from '@clinicare/db';
import { ATTACK, newClinic, pdf, newPatient, removeSeededClinics, seedFull, seedLegacyDocuments, sha, signedIn, storedSecrets, type SeededIds } from './clinic-fixtures';
import { app } from './app';
import type { ClinicSession } from './auth-routes';
import { png } from './image-fixtures';
import { addIntegrationMember, assertSafeIntegrationDatabase, grantIntegrationPlan, integration } from './integration-support';
import { EXPORT_MAX_FILE_BYTES, exportPatient } from './patient-export';
import { permissionsFor } from './permissions';
import * as storageModule from './storage';
import * as auditModule from './clinic-audit';

async function download(actor: ClinicSession, patientId: string) {
  const result = await exportPatient(actor, patientId);
  if (!result) throw new Error('Exportação recusada.');
  const bytes = new Uint8Array(await new Response(result.stream).arrayBuffer());
  const archive = new PizZip(bytes, { checkCRC32: true });
  const names = Object.keys(archive.files);
  return {
    filename: result.filename,
    bytes,
    archive,
    names,
    file: (name: string) => Buffer.from(archive.files[name]!.asUint8Array()),
    text: (name: string) => archive.files[name]!.asText(),
    data: () => JSON.parse(archive.files['dados.json']!.asText()) as any,
  };
}

const auditOf = (tenantId: string, patientId: string) => getDatabase().select().from(clinicAuditLog)
  .where(and(eq(clinicAuditLog.tenantId, tenantId), eq(clinicAuditLog.action, 'patient.export'), eq(clinicAuditLog.targetId, patientId)));

let clinic: Awaited<ReturnType<typeof newClinic>>;
let other: Awaited<ReturnType<typeof newClinic>>;
let professionalId: string;
let professionalEmail: string;
let patientId: string;
let emptyId: string;
let neighborId: string;
let foreignId: string;
let seeded: Awaited<ReturnType<typeof seedFull>>;

integration('exportação dos dados do paciente (LGPD)', () => {
  beforeAll(async () => {
    assertSafeIntegrationDatabase();
    await migrateDatabase();
    clinic = await newClinic('exporta');
    other = await newClinic('vizinha');
    professionalId = randomUUID();
    professionalEmail = `integration-profissional-${professionalId}@example.test`;
    await getDatabase().insert(authUsers).values({ id: professionalId, name: 'Dra. Profissional', email: professionalEmail, emailVerified: true });
    await getDatabase().insert(userTenantMemberships).values({ userId: professionalId, tenantId: clinic.tenantId, role: 'professional' });
    patientId = await newPatient(clinic.tenantId, `Joana Titular ${ATTACK}`, { email: 'joana.titular@example.test', phone: '5585988887777', cpf: '52998224725', notes: `Observações do cadastro ${ATTACK}` });
    emptyId = await newPatient(clinic.tenantId, 'Paciente Sem Nada');
    neighborId = await newPatient(clinic.tenantId, 'Vizinho De Cadastro', { email: 'vizinho.cadastro@example.test', phone: '5585911112222', notes: 'Segredo do vizinho' });
    foreignId = await newPatient(other.tenantId, 'Pessoa De Outra Clinica', { email: 'outra.clinica@example.test', phone: '5585933334444' });
    seeded = await seedFull(clinic.tenantId, patientId, professionalId, 'titular');
    await seedFull(clinic.tenantId, neighborId, professionalId, 'vizinho');
    const outsider = other.actor.userId;
    await seedFull(other.tenantId, foreignId, outsider, 'forasteiro');
  }, 60_000);

  afterAll(async () => {
    const tenantIds = [clinic?.tenantId, other?.tenantId].filter((id): id is string => !!id);
    await removeSeededClinics(tenantIds);
    await closeDatabase();
  });

  it('exporta todas as seções, com arquivos, respostas junto das perguntas e o cancelado marcado', async () => {
    const zip = await download(clinic.actor, patientId);
    expect(zip.filename).toMatch(/^dados-do-paciente-\d{4}-\d{2}-\d{2}\.zip$/);
    const base = 'fotos/2026-03-10-limpeza-de-pele-titular';
    const term = 'contratos/2026-03-02-termo-de-consentimento-titular';
    expect(zip.names).toEqual([
      `${base}-antes-1.png`, `${base}-antes-2.png`, `${base}-durante-1.webp`, `${base}-depois-1.jpg`,
      `${term}-1-original.pdf`, `${term}-1-assinado.pdf`, 'anexos/2026-03-12-laudo-titular-1.pdf', 'dados.json', 'resumo.html',
    ]);
    for (const name of zip.names) expect(name).toMatch(/^([a-z0-9-]+\/)?[a-z0-9-]+\.[a-z]+$/);
    expect(zip.file(`${base}-antes-1.png`).equals(Buffer.from(seeded.photos.before))).toBe(true);
    // Acima dos limites do detector, a extensão ainda sai do conteúdo.
    expect(zip.file(`${base}-antes-2.png`).equals(Buffer.from(seeded.photos.large))).toBe(true);
    expect(zip.file(`${term}-1-original.pdf`).equals(Buffer.from(seeded.original))).toBe(true);
    expect(zip.file(`${term}-1-assinado.pdf`).equals(Buffer.from(seeded.signed))).toBe(true);

    const data = zip.data();
    expect(Object.keys(data)).toEqual(['sobre', 'clínica', 'cadastro', 'pendênciasDoCadastro', 'agendamentos', 'confirmações', 'enviosPeloWhatsApp', 'atendimentos', 'anamneses', 'evolução', 'problemasEAlergias', 'acompanhamentos', 'pagamentos', 'contratos', 'anexos', 'oportunidades', 'orçamentos', 'açõesDoRadar', 'consentimentos']);
    expect(data.sobre.geradoEm).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(data.clínica.nome).toBe(clinic.name);
    expect(data.cadastro).toMatchObject({ nomeCompleto: `Joana Titular ${ATTACK}`, email: 'joana.titular@example.test', telefone: '5585988887777', cpf: '52998224725', dataDeNascimento: '1990-04-05', observações: `Observações do cadastro ${ATTACK}`, situação: 'ativo' });
    expect(data.pendênciasDoCadastro).toEqual([expect.objectContaining({ tipo: 'pendencia-titular', resolvidaEm: '2026-03-09T12:00:00.000Z' })]);
    expect(data.agendamentos).toHaveLength(2);
    expect(data.agendamentos[0]).toMatchObject({ número: 1, início: '2026-03-10T17:00:00.000Z', situação: 'atendimento realizado', profissional: 'Dra. Profissional', observações: `Nota do agendamento titular ${ATTACK}`, procedimentos: [{ nome: 'Limpeza de Pele titular', situação: 'realizado', acompanhamento: 1 }] });
    expect(data.agendamentos[1]).toMatchObject({ situação: 'cancelado', excluídoEm: '2026-03-19T12:00:00.000Z' });
    expect(data.agendamentos.map((row: any) => row.marcadoComoEncaixe)).toEqual([true, undefined]);

    expect(data['confirmações']).toEqual([
      { agendamento: 1, primeiroLinkGeradoEm: '2026-03-08T12:00:00.000Z', válidoAté: '2026-03-10T17:00:00.000Z', confirmadoPeloPacienteEm: null, invalidadoEm: '2026-03-09T11:00:00.000Z' },
      { agendamento: 1, primeiroLinkGeradoEm: '2026-03-09T12:00:00.000Z', linkAtualGeradoEm: '2026-03-09T13:00:00.000Z', válidoAté: '2026-03-10T17:00:00.000Z', confirmadoPeloPacienteEm: '2026-03-09T15:00:00.000Z', invalidadoEm: null },
    ]);

    expect(data.enviosPeloWhatsApp).toEqual([
      expect.objectContaining({ agendamento: 1 }),
      { acompanhamento: 1, linkDeAssinaturaDoContrato: expect.any(String), situação: 'enviada', últimoEnvioEm: '2026-03-03T12:00:00.000Z', registradoEm: '2026-03-03T12:00:00.000Z' },
    ]);

    const [visit, cancelled] = data.atendimentos;
    expect(visit).toMatchObject({ situação: 'realizado', profissional: 'Dra. Profissional', agendamento: 1, acompanhamento: 1, observações: 'Evolução titular' });
    expect(visit.ficha).toEqual([
      { pergunta: 'Tem alergia?', resposta: 'Sim' },
      { pergunta: `Qual alergia? ${ATTACK}`, resposta: 'Látex titular' },
      { pergunta: 'Turnos preferidos', resposta: ['manhã', 'tarde'] },
      { pergunta: 'Consentimento', textoInformativo: 'Li e concordo com o procedimento.' },
    ]);
    expect(visit.fotos.map((photo: any) => [photo.momento, photo.situação.split(' ')[0], photo.arquivo])).toEqual([
      ['antes', 'disponível', `${base}-antes-1.png`], ['antes', 'disponível', `${base}-antes-2.png`], ['durante', 'disponível', `${base}-durante-1.webp`],
      ['depois', 'disponível', `${base}-depois-1.jpg`], ['depois', 'excluída', undefined],
    ]);
    expect(visit.fotos[0].observações).toBe('Foto de entrada titular');
    expect(cancelled).toMatchObject({ situação: 'cancelado', motivoDoCancelamento: 'Lançado por engano titular' });

    const forms = data.anamneses;
    const answered = forms.find((form: any) => form.situação === 'respondida');
    expect(answered.respostas).toContainEqual({ pergunta: `Qual alergia? ${ATTACK}`, resposta: 'Pólen titular' });
    expect(answered.respostas).toContainEqual({ pergunta: 'extra', resposta: 'campo antigo' });
    expect(answered.observaçõesDaClínica).toEqual([expect.objectContaining({ texto: 'Observação da clínica titular' })]);
    const draft = forms.find((form: any) => form.situação === 'rascunho não enviado');
    expect(draft.enviadaEm).toBeNull();
    expect(draft.rascunhoNãoEnviado).toContainEqual({ pergunta: 'Pergunta que não apareceu', resposta: 'Rascunho titular' });

    expect(data['evolução']).toEqual([
      { número: 1, data: '2026-03-10T18:00:00.000Z', situação: 'retificada', texto: `Texto da evolução titular ${ATTACK}`, profissional: 'Dra. Profissional', atendimento: 1, retificaANúmero: null, retificadaPelaNúmero: 2, anuladaEm: null, motivoDaAnulação: null, registradaEm: '2026-03-10T18:05:00.000Z' },
      { número: 2, data: '2026-03-11T18:00:00.000Z', situação: 'anulada', texto: 'Retificação titular', profissional: 'Dra. Profissional', atendimento: null, retificaANúmero: 1, retificadaPelaNúmero: null, anuladaEm: '2026-03-12T12:00:00.000Z', motivoDaAnulação: 'Motivo da anulação titular', registradaEm: '2026-03-11T18:05:00.000Z' },
    ]);
    expect(data.problemasEAlergias).toEqual([
      { tipo: 'alergia', descrição: 'Alergia titular', profissional: 'Dra. Profissional', registradoEm: '2026-03-01T12:00:00.000Z', resolvidoEm: null },
      { tipo: 'problema', descrição: 'Problema titular', profissional: 'Dra. Profissional', registradoEm: '2026-03-02T12:00:00.000Z', resolvidoEm: '2026-03-05T12:00:00.000Z' },
    ]);

    expect(data.acompanhamentos[0]).toMatchObject({ número: 1, oferta: 'Oferta titular', valor: { centavos: 30000, formatado: 'R$ 300,00' }, procedimentos: [{ sessõesContratadas: 2, sessõesRealizadas: 1, preçoDaSessão: { centavos: 15000 } }] });
    expect(data.acompanhamentos[0].vencimentos).toEqual([
      { número: 1, vencimento: '2026-03-15', valor: { centavos: 10000, formatado: 'R$ 100,00' }, emAberto: { centavos: 0, formatado: 'R$ 0,00' }, situação: 'quitada' },
      { número: 2, vencimento: '2026-04-15', valor: { centavos: 20000, formatado: 'R$ 200,00' }, emAberto: { centavos: 15000, formatado: 'R$ 150,00' }, situação: 'atrasada' },
    ]);
    expect(data.acompanhamentos[1].vencimentos).toEqual([]);
    expect(data.acompanhamentos[1]).toMatchObject({ situação: 'cancelado', motivoDoCancelamento: 'Desistência titular' });
    expect(data.pagamentos[0]).toMatchObject({ número: 1, agendamento: 1, forma: 'Pix', valor: { centavos: 15000, formatado: 'R$ 150,00' }, observações: 'Comprovante titular', situação: 'registrado' });
    expect(data.pagamentos[1]).toMatchObject({ agendamento: null, situação: 'excluído', motivoDaExclusão: 'Lançado em dobro titular', ajustes: [{ tipo: 'estorno', pagamentoRelacionado: 1 }] });

    const [contract, replaced] = data.contratos;
    expect(contract).toMatchObject({ título: 'Termo de Consentimento titular', situação: 'assinado', texto: 'Texto do contrato titular', arquivoOriginal: `${term}-1-original.pdf`, arquivoAssinado: `${term}-1-assinado.pdf`, dadosDoPacienteNoDocumento: { nome: 'Nome no contrato titular', cpf: '52998224725', dataDeAplicação: '10/03/2026' } });
    expect(replaced).toMatchObject({ situação: 'cancelado', arquivoOriginal: null, assinaturaDoPaciente: null });
    const signature = contract.assinaturaDoPaciente;
    expect(signature).toMatchObject({ nomeRegistrado: 'Assinante titular', situação: 'assinada', assinadoEm: '2026-03-02T14:00:00.000Z' });
    expect(signature.linksDeAssinatura).toHaveLength(1);
    expect(signature.registros).toEqual([expect.objectContaining({ evento: 'confirmação da assinatura', endereçoDeIp: '203.0.113.7', dispositivo: { sistema: 'Plataforma-paciente', fusoHorário: 'America/Sao_Paulo', idiomas: 'pt-BR', resoluçãoDaTela: '1080, 2400' } })]);
    expect(signature.envios).toEqual([expect.objectContaining({ meio: 'assinatura desenhada na plataforma', situação: 'confirmada', textoDeAceite: 'Li e aceito titular', posiçãoNoDocumento: { página: 1, horizontal: 0.1, vertical: 0.2, largura: 0.3, altura: 0.1 } })]);
    expect(signature.assinaturasRegistradas).toEqual([expect.objectContaining({ textoDeAceite: 'Aceite registrado titular' })]);
    expect(signature.assinaturaExterna.flatMap((item: any) => item.recebimentos.map((receipt: any) => [receipt.validação, receipt.nomeNoCertificado]))).toEqual(expect.arrayContaining([['validada', 'TITULAR titular'], ['inválida', undefined]]));
    expect(signature.prévias).toHaveLength(1);
    expect(signature.eventos).toEqual([expect.objectContaining({ evento: 'assinatura confirmada' })]);

    expect(zip.file('anexos/2026-03-12-laudo-titular-1.pdf').equals(Buffer.from(seeded.report))).toBe(true);
    expect(data.anexos).toEqual([
      { número: 1, título: 'Laudo titular', nomeDoArquivoEnviado: 'laudo-titular.pdf', categoria: 'exame', dataDoDocumento: '2026-03-12', atendimento: 1, profissional: 'Dra. Profissional', enviadoEm: '2026-03-12T13:00:00.000Z', situação: 'disponível', excluídoEm: null, motivoDaExclusão: null, arquivo: 'anexos/2026-03-12-laudo-titular-1.pdf' },
      { número: 2, título: 'Exame trocado titular', nomeDoArquivoEnviado: null, categoria: 'exame', dataDoDocumento: null, atendimento: null, profissional: 'Dra. Profissional', enviadoEm: '2026-03-13T13:00:00.000Z', situação: 'excluído (o arquivo não é mais mantido)', excluídoEm: '2026-03-14T13:00:00.000Z', motivoDaExclusão: 'Paciente errado titular' },
    ]);

    expect(data.oportunidades).toEqual([
      {
        número: 1, nome: 'Lead titular', telefone: '5585977776666', origem: 'Instagram', interesse: 'Interesse titular', procedimento: 'Limpeza de Pele titular',
        valorEstimado: { centavos: 45000, formatado: 'R$ 450,00' }, observações: 'Conversa titular', etapa: 'perdido', motivoDaPerda: 'preço', observaçãoDaPerda: 'Achou caro titular',
        situação: 'registrada', criadaEm: '2026-02-01T12:00:00.000Z', últimaMovimentaçãoEm: '2026-02-03T12:00:00.000Z', excluídaEm: null,
        histórico: [
          { evento: 'criação', de: null, para: 'novo', ocorridoEm: '2026-02-01T12:00:00.000Z' },
          { evento: 'mudança de etapa', de: 'novo', para: 'perdido', ocorridoEm: '2026-02-03T12:00:00.000Z' },
        ],
      },
      expect.objectContaining({ número: 2, nome: 'Lead excluído titular', situação: 'excluída', excluídaEm: '2026-02-04T12:00:00.000Z', telefone: null, histórico: [] }),
    ]);

    const accepted = { versãoDoTexto: LEGAL_VERSION, agendamento: null };
    expect(data.consentimentos).toEqual([
      { ...accepted, onde: 'formulário de interesse do site', aceitoEm: '2026-02-01T12:00:00.000Z' },
      { ...accepted, onde: 'anamnese por link', aceitoEm: '2026-03-05T12:00:00.000Z' },
      { ...accepted, onde: 'confirmação de presença', aceitoEm: '2026-03-09T15:00:00.000Z', agendamento: 1 },
    ]);
    expect(data['açõesDoRadar']).toEqual([
      { tipo: 'risco de falta', ação: 'chamado', valorRecuperado: null, agendamento: 1, acompanhamento: null, procedimento: null, registradaEm: '2026-03-09T10:00:00.000Z', desfeitaEm: '2026-03-09T11:00:00.000Z' },
      { tipo: 'orçamento parado', ação: 'recuperado', valorRecuperado: { centavos: 12345, formatado: 'R$ 123,45' }, agendamento: null, acompanhamento: null, procedimento: null, registradaEm: '2026-03-20T10:00:00.000Z', desfeitaEm: null },
    ]);

    const html = zip.text('resumo.html');
    expect(html).not.toContain('<script');
    expect(html).toContain('&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; &#39;aspas&#39;');
    for (const name of zip.names.slice(0, 7)) expect(html).toContain(`<a href="${name}">`);

    const [audit] = await auditOf(clinic.tenantId, patientId);
    expect(audit).toMatchObject({ actorUserId: clinic.actor.userId, targetType: 'patient' });
    expect(audit!.detail).toEqual({ pendênciasDoCadastro: 1, agendamentos: 2, confirmações: 2, enviosPeloWhatsApp: 2, atendimentos: 2, anamneses: 2, evolução: 2, problemasEAlergias: 2, acompanhamentos: 2, pagamentos: 2, contratos: 2, anexos: 2, oportunidades: 2, orçamentos: 0, açõesDoRadar: 2, consentimentos: 3, arquivos: 7 });
  }, 60_000);

  it('não leva segredo, e-mail da equipe, representante nem dado de outro paciente ou outra clínica', async () => {
    const zip = await download(clinic.actor, patientId);
    const secrets = await storedSecrets();
    expect(secrets.has(seeded.originalKey)).toBe(true);
    expect(secrets.size).toBeGreaterThan(100);
    const forbidden = [
      ...secrets,
      professionalEmail, clinic.email, other.email, 'representante-titular@example.test', 'Representante Sigiloso', 'ACEITE DO REPRESENTANTE', '198.51.100.99', 'Plataforma-representante',
      'CREFITO-REGISTRO', 'OUTRA PESSOA QUALQUER', 'signer_mismatch', 'erro interno',
      'visitor-', 'canvas-', sha('9999-titular'),
      'Vizinho De Cadastro', 'vizinho', 'Terceiro', '5585911112222', 'Segredo do vizinho',
      'Pessoa De Outra Clinica', 'forasteiro', 'outra.clinica@example.test', '5585933334444', other.name,
      clinic.tenantId, other.tenantId, patientId, neighborId, professionalId, clinic.actor.userId,
    ];
    const contents = [Buffer.from(zip.bytes), ...zip.names.map((name) => zip.file(name))];
    for (const value of forbidden) {
      const found = contents.some((content) => content.includes(value));
      expect(found ? value : null).toBeNull();
    }
    // Nenhum id interno nem chave de objeto (todos são UUIDs) no que a pessoa lê.
    for (const name of ['dados.json', 'resumo.html']) expect(zip.text(name)).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
  }, 60_000);

  it('devolve null para paciente de outra clínica ou id inválido, sem auditoria', async () => {
    expect(await exportPatient(clinic.actor, foreignId)).toBeNull();
    expect(await exportPatient(other.actor, patientId)).toBeNull();
    expect(await exportPatient(clinic.actor, randomUUID())).toBeNull();
    expect(await exportPatient(clinic.actor, 'não-é-uuid')).toBeNull();
    expect(await auditOf(clinic.tenantId, foreignId)).toEqual([]);
    expect(await auditOf(other.tenantId, patientId)).toEqual([]);
  });

  it('recusa quem não tem a permissão de exportar', async () => {
    for (const role of ['professional', 'reception'] as const) {
      await expect(exportPatient({ ...clinic.actor, role, permissions: permissionsFor(role) }, patientId)).rejects.toMatchObject({ status: 403, code: 'CLINIC_PERMISSION_REQUIRED' });
    }
  });

  it('na rota, só o administrador baixa, com cabeçalhos e auditoria; HEAD não gera nada', async () => {
    // Sem o recurso de equipe, só o administrador mais antigo entraria.
    await grantIntegrationPlan(clinic.tenantId, 'standard');
    const [admin, professional, reception] = await Promise.all((['admin', 'professional', 'reception'] as const).map((role) => addIntegrationMember(app, clinic.tenantId, role)));
    const patient = await newPatient(clinic.tenantId, 'Paciente Da Rota');
    await seedFull(clinic.tenantId, patient, professionalId, 'rota');
    const call = (id: string, headers?: Record<string, string>, method = 'GET') => app.request(`/api/patients/${id}/export`, { method, headers });

    expect((await call(patient)).status).toBe(401);
    for (const member of [professional!, reception!]) {
      for (const method of ['GET', 'HEAD']) expect((await call(patient, member.headers, method)).status).toBe(403);
      expect(await (await call(patient, member.headers)).json()).toMatchObject({ code: 'CLINIC_PERMISSION_REQUIRED' });
    }
    for (const id of [foreignId, randomUUID(), 'não-é-uuid']) expect((await call(id, admin!.headers)).status).toBe(404);

    const reads = spyOn(storageModule, 'downloadObjectBytes');
    try {
      const probe = await call(patient, admin!.headers, 'HEAD');
      expect(probe.status).toBe(405);
      expect(probe.headers.get('allow')).toBe('GET');
      expect(reads).not.toHaveBeenCalled();
    } finally {
      reads.mockRestore();
    }
    expect(await auditOf(clinic.tenantId, patient)).toEqual([]);
    expect(await auditOf(clinic.tenantId, foreignId)).toEqual([]);

    // Qualquer outro 500, mesmo com código próprio, continua sem dizer nada.
    const failing = spyOn(auditModule, 'recordClinicAudit').mockRejectedValueOnce(Object.assign(new Error('segredo do banco'), { status: 500, code: 'OUTRO_ERRO' }));
    try {
      const failed = await call(patient, admin!.headers);
      expect([failed.status, await failed.json()]).toEqual([500, { error: 'Ocorreu um erro inesperado.' }]);
    } finally {
      failing.mockRestore();
    }

    const response = await call(patient, admin!.headers);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/zip');
    expect(response.headers.get('content-disposition')).toMatch(/^attachment; filename="dados-do-paciente-\d{4}-\d{2}-\d{2}\.zip"$/);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    const archive = new PizZip(new Uint8Array(await response.arrayBuffer()), { checkCRC32: true });
    expect(JSON.parse(archive.files['dados.json']!.asText()).cadastro.nomeCompleto).toBe('Paciente Da Rota');
    expect(Object.keys(archive.files)).toHaveLength(9);
    expect(await auditOf(clinic.tenantId, patient)).toEqual([expect.objectContaining({ actorUserId: admin!.userId })]);
  });

  it('exporta um paciente sem nada, inclusive desativado', async () => {
    await getDatabase().update(patients).set({ deletedAt: new Date() }).where(eq(patients.id, emptyId));
    const zip = await download(clinic.actor, emptyId);
    expect(zip.names).toEqual(['dados.json', 'resumo.html']);
    const data = zip.data();
    expect(data.cadastro).toMatchObject({ nomeCompleto: 'Paciente Sem Nada', email: null, telefone: null, cpf: null, observações: null, situação: 'desativado' });
    for (const key of ['pendênciasDoCadastro', 'agendamentos', 'confirmações', 'enviosPeloWhatsApp', 'atendimentos', 'anamneses', 'evolução', 'problemasEAlergias', 'acompanhamentos', 'pagamentos', 'contratos', 'anexos', 'oportunidades', 'orçamentos', 'açõesDoRadar', 'consentimentos']) expect(data[key]).toEqual([]);
    expect(zip.text('resumo.html')).toContain('Nenhum registro.');
    expect((await auditOf(clinic.tenantId, emptyId))[0]!.detail).toMatchObject({ arquivos: 0 });
  });

  it('leva todos os documentos de um contrato com linhas legadas, e o PDF renderizado que for outro arquivo', async () => {
    const patient = await newPatient(clinic.tenantId, 'Paciente Com Legado');
    const data = await seedFull(clinic.tenantId, patient, professionalId, 'legado');
    const legacy = await seedLegacyDocuments(clinic.tenantId, data.ids.cancelledContract, 'zip');
    const zip = await download(clinic.actor, patient);
    const contracts = zip.names.filter((name) => name.startsWith('contratos/'));
    // Original e assinado do primeiro contrato, e os três do legado.
    expect(contracts).toHaveLength(5);
    const inZip = contracts.map((name) => sha(zip.file(name)));
    for (const hash of legacy.hashes) expect(inZip).toContain(hash);
    const [, entry] = zip.data().contratos;
    const listed = [entry.arquivoOriginal, ...entry.outrosArquivos.map((item: any) => item.arquivo)];
    expect(listed.map((name: string) => sha(zip.file(name))).sort()).toEqual([...legacy.hashes].sort());
    for (const name of listed) expect(zip.text('resumo.html')).toContain(`href="${name}"`);
    await getDatabase().update(patients).set({ deletedAt: new Date() }).where(eq(patients.id, patient));
  }, 60_000);

  it('avisa o que não pôde ser lido ou não confere, sem derrubar o ZIP', async () => {
    const db = getDatabase();
    const patient = await newPatient(clinic.tenantId, 'Paciente Com Arquivo Perdido');
    const data = await seedFull(clinic.tenantId, patient, professionalId, 'perdido');
    await storageModule.deleteObject(data.photoKeys.before);
    // O objeto guardado deixa de conferir com o resumo registrado do contrato assinado.
    await storageModule.uploadObjectBytes(data.signedKey, pdf('conteúdo trocado'), 'application/pdf');
    const zip = await download(clinic.actor, patient);
    expect(zip.names).toContain('arquivos-nao-incluidos.txt');
    expect(zip.names.filter((name) => name.startsWith('fotos/'))).toHaveLength(3);
    expect(zip.names.filter((name) => name.startsWith('contratos/'))).toEqual([expect.stringMatching(/-1-original\.pdf$/)]);
    const notice = zip.text('arquivos-nao-incluidos.txt');
    expect(notice).toContain('- Foto (antes) do atendimento de 10/03/2026: Limpeza de Pele perdido (não pôde ser lido)');
    expect(notice).toContain('- Contrato "Termo de Consentimento perdido" de 02/03/2026 (versão assinada mais recente) (não pôde ser lido)');
    expect(notice).not.toContain(data.photoKeys.before);
    const json = zip.data();
    expect(json.atendimentos[0].fotos[0]).toMatchObject({ arquivo: null, avisoSobreArquivo: expect.stringContaining('arquivos-nao-incluidos.txt') });
    expect(json.contratos[0]).toMatchObject({ arquivoAssinado: null, avisoSobreArquivo: expect.any(String) });
    await db.update(patients).set({ deletedAt: new Date() }).where(eq(patients.id, patient));
  }, 60_000);

  it('deixa de fora, sem baixar, o arquivo grande demais para a memória, e diz o motivo', async () => {
    const patient = await newPatient(clinic.tenantId, 'Paciente Com Arquivo Enorme');
    const data = await seedFull(clinic.tenantId, patient, professionalId, 'enorme');
    // O envio é direto ao storage, então um objeto assim pode existir.
    await storageModule.uploadObjectBytes(data.photoKeys.before, png(16, 16, EXPORT_MAX_FILE_BYTES), 'image/png');
    await expect(storageModule.downloadObjectBytes(data.photoKeys.before, EXPORT_MAX_FILE_BYTES)).rejects.toMatchObject({ name: 'ObjectTooLarge' });
    const zip = await download(clinic.actor, patient);
    expect(zip.bytes.byteLength).toBeLessThan(10_000_000);
    // Os demais arquivos, lidos depois dele, entram normalmente.
    expect(zip.names.filter((name) => name.startsWith('fotos/'))).toHaveLength(3);
    expect(zip.names.filter((name) => name.startsWith('contratos/'))).toHaveLength(2);
    expect(zip.text('arquivos-nao-incluidos.txt')).toContain('- Foto (antes) do atendimento de 10/03/2026: Limpeza de Pele enorme (passa de 50 MB e é grande demais para esta cópia)');
    expect(zip.data().atendimentos[0].fotos[0]).toMatchObject({ arquivo: null, avisoSobreArquivo: expect.stringContaining('arquivos-nao-incluidos.txt') });
    await storageModule.deleteObject(data.photoKeys.before);
  }, 60_000);

  it.each([
    ['nota do agendamento', async (id: SeededIds) => getDatabase().update(appointments).set({ notesCiphertext: Buffer.alloc(40, 1).toString('base64') }).where(eq(appointments.id, id.appointment))],
    ['nota do atendimento', async (id: SeededIds) => getDatabase().update(attendances).set({ notesCiphertext: Buffer.alloc(40, 1).toString('base64') }).where(eq(attendances.id, id.attendance))],
    ['evidência da assinatura', async (id: SeededIds) => getDatabase().update(signatureRevisions).set({ evidenceCiphertext: Buffer.alloc(40, 1).toString('base64') }).where(eq(signatureRevisions.participantId, id.participant))],
    ['cadastro', async (_id: SeededIds, patient: string) => getDatabase().update(patients).set({ notesCiphertext: 'AAAA', notesNonce: 'AAAA', notesKeyVersion: 1 }).where(eq(patients.id, patient))],
  ])('interrompe antes de enviar quando um campo não abre: %s', async (label, corrupt) => {
    const patient = await newPatient(clinic.tenantId, `Paciente Corrompido ${label}`);
    const { ids } = await seedFull(clinic.tenantId, patient, professionalId, `corrompido ${randomUUID().slice(0, 8)}`);
    await corrupt(ids, patient);
    const reads = spyOn(storageModule, 'downloadObjectBytes');
    try {
      await expect(exportPatient(clinic.actor, patient)).rejects.toMatchObject({ status: 500, code: 'PATIENT_EXPORT_UNREADABLE_DATA' });
      // Pela rota, a tela recebe o motivo; o restante dos erros 500 continua genérico.
      const response = await app.request(`/api/patients/${patient}/export`, { headers: await signedIn(clinic.email) });
      expect([response.status, await response.json()]).toEqual([500, {
        code: 'PATIENT_EXPORT_UNREADABLE_DATA', error: 'Não foi possível ler um dado protegido deste paciente. A exportação não foi gerada.',
      }]);
      expect(reads).not.toHaveBeenCalled();
    } finally {
      reads.mockRestore();
    }
    expect(await auditOf(clinic.tenantId, patient)).toEqual([]);
  }, 60_000);

  it('só lê arquivos depois de encerrar a transação, sob demanda, e para quando o cliente cancela', async () => {
    const openTransactions: number[] = [];
    const real = storageModule.downloadObjectBytes;
    const reads = spyOn(storageModule, 'downloadObjectBytes').mockImplementation(async (key: string) => {
      const result = await getDatabase().execute(sql`select count(*)::int as total from pg_stat_activity where datname = current_database() and state like 'idle in transaction%'`);
      openTransactions.push((result.rows[0] as { total: number }).total);
      return real(key);
    });
    try {
      const result = (await exportPatient(clinic.actor, patientId))!;
      expect(reads).not.toHaveBeenCalled();
      const reader = result.stream.getReader();
      await reader.read();
      expect(reads).toHaveBeenCalledTimes(1);
      await reader.cancel();
      expect((await reader.read()).done).toBe(true);
      expect(reads).toHaveBeenCalledTimes(1);
      expect(openTransactions).toEqual([0]);
    } finally {
      reads.mockRestore();
    }
  });
});
