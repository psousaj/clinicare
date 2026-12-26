import '@testing-library/jest-dom/vitest';
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderAt, reply, stubSession, type Routes } from '@/test-session';

beforeEach(() => { vi.stubGlobal('scrollTo', vi.fn()); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const base = '/public/anamnesis/tok';
const yesNo = { type: 'boolean', 'x-kind': 'boolean' };
const schema = {
  type: 'object', required: ['objetivo', 'remedio', 'sol'], 'x-propertyOrder': ['objetivo', 'remedio', 'qual', 'condicoes', 'sol'],
  'x-sections': [{ id: 'busca', title: 'O que você procura' }, { id: 'saude', title: 'Sua saúde' }, { id: 'pele', title: 'Sua pele' }],
  properties: {
    objetivo: { type: 'string', title: 'O que você quer cuidar?', 'x-section': 'busca' },
    remedio: { ...yesNo, title: 'Usa algum remédio?', 'x-section': 'saude' },
    qual: { type: 'string', title: 'Qual remédio?', 'x-section': 'saude', 'x-visibleWhen': { field: 'remedio', equals: true } },
    condicoes: { type: 'array', 'x-kind': 'multi', uniqueItems: true, items: { type: 'string', enum: ['Diabetes', 'Pressão alta'] }, title: 'O que você já teve?', 'x-section': 'saude' },
    sol: { ...yesNo, title: 'Tomou sol forte?', 'x-section': 'pele' },
  },
};
const branding = { clinicName: 'Clínica Essenza', professionalName: null, professionalRegistration: null };

async function open({ draft = {}, form = schema, routes = {} }: { draft?: Record<string, unknown>; form?: unknown; routes?: Routes } = {}) {
  const session = stubSession('reception', { [`GET ${base}`]: () => ({ title: 'Anamnese geral', description: 'Leva 5 minutos.', draft, privacyPath: '/privacidade', schema: form, branding }), [`PUT ${base}/draft`]: () => ({ saved: true }), [`POST ${base}/submit`]: () => ({ submitted: true }), ...routes });
  renderAt('/formulario/tok');
  const user = userEvent.setup();
  await user.click(await screen.findByRole('checkbox', { name: /^Autorizo/ }));
  return { ...session, user, press: (name: string) => user.click(screen.getByRole('button', { name })) };
}
const step = (name: string) => screen.getByRole('heading', { level: 2, name });
const answerOf = (question: string) => screen.getByText(question, { selector: 'dt' }).nextElementSibling;
const group = (name: RegExp) => within(screen.getByRole('radiogroup', { name }));

describe('formulário do paciente em etapas', () => {
  it('uma seção por vez, com a posição; Continuar valida a etapa e leva ao primeiro problema', async () => {
    const { user, press } = await open();
    expect(step('O que você procura')).toHaveAccessibleDescription('1 de 3');
    expect(screen.queryByRole('button', { name: 'Voltar' })).not.toBeInTheDocument();
    await press('Continuar');
    const goal = screen.getByLabelText(/O que você quer cuidar/);
    expect(goal).toHaveFocus();
    expect(goal).toBeInvalid();
    expect(goal).toHaveAccessibleDescription('Campo obrigatório.');
    expect(screen.getByText('Falta corrigir 1 resposta nesta parte.')).toHaveAttribute('role', 'status');
    await user.type(goal, 'Manchas');
    expect(goal).toBeValid();
    await press('Continuar');
    expect(step('Sua saúde')).toHaveFocus();
    expect(step('Sua saúde')).toHaveAccessibleDescription('2 de 3');
    expect(screen.queryByText('Leva 5 minutos.')).not.toBeInTheDocument();
    await press('Continuar');
    expect(group(/Usa algum remédio/).getByRole('radio', { name: 'Sim' })).toHaveFocus();
    await press('Voltar');
    expect(screen.getByLabelText(/O que você quer cuidar/)).toHaveValue('Manchas');
  });

  it('Enter avança, e a pergunta condicional aparece logo abaixo de quem a exibe', async () => {
    const { user } = await open();
    await user.type(screen.getByLabelText(/O que você quer cuidar/), 'Manchas{Enter}');
    expect(step('Sua saúde')).toBeInTheDocument();
    expect(screen.queryByLabelText('Qual remédio?')).not.toBeInTheDocument();
    await user.click(group(/Usa algum remédio/).getByRole('radio', { name: 'Sim' }));
    expect(screen.getByLabelText('Qual remédio?')).toBeInTheDocument();
  });

  it('a revisão mostra tudo, Alterar volta à etapa e de lá direto para a revisão; só então envia', async () => {
    const { user, press, called } = await open({ draft: { objetivo: 'Manchas', remedio: true, qual: 'Losartana', condicoes: ['Diabetes'], sol: false } });
    expect(step('Sua pele')).toBeInTheDocument();
    await press('Revisar respostas');
    expect(step('Confira suas respostas')).toHaveFocus();
    expect(answerOf('Usa algum remédio?')).toHaveTextContent('Sim');
    expect(answerOf('O que você já teve?')).toHaveTextContent('Diabetes');
    expect(answerOf('Tomou sol forte?')).toHaveTextContent('Não');
    await press('Alterar Sua saúde');
    expect(step('Sua saúde')).toHaveFocus();
    await user.click(group(/Usa algum remédio/).getByRole('radio', { name: 'Não' }));
    await user.click(screen.getByRole('checkbox', { name: 'Diabetes' }));
    await press('Voltar à revisão');
    expect(answerOf('Usa algum remédio?')).toHaveTextContent('Não');
    expect(screen.queryByText('Qual remédio?')).not.toBeInTheDocument();
    expect(answerOf('O que você já teve?')).toHaveTextContent('Não respondida');
    expect(called('POST', `${base}/submit`)).toHaveLength(0);
    await press('Enviar anamnese');
    expect(await screen.findByRole('heading', { name: 'Anamnese enviada. Obrigado!' })).toHaveFocus();
    expect(called('POST', `${base}/submit`)[0]!.body).toMatchObject({ answers: { objetivo: 'Manchas', remedio: false, sol: false } });
    expect((called('POST', `${base}/submit`)[0]!.body as { answers: object }).answers).not.toHaveProperty('qual');
  });

  it('o rascunho reabre na parte em que a pessoa parou, com aviso, e o consentimento continua à mão', async () => {
    const { press } = await open({ draft: { objetivo: 'Manchas', condicoes: ['Diabetes'] } });
    expect(step('Sua saúde')).toBeInTheDocument();
    expect(screen.getByText(/Você parou nesta parte/)).toBeVisible();
    expect(screen.getByRole('checkbox', { name: 'Diabetes' })).toBeChecked();
    expect(screen.queryByRole('checkbox', { name: /^Autorizo/ })).not.toBeInTheDocument();
    await press('Rever');
    expect(screen.getByRole('checkbox', { name: /^Autorizo/ })).toBeChecked();
  });

  it('formulário antigo sem seções é dividido sozinho, sem inventar títulos', async () => {
    const properties = Object.fromEntries(Array.from({ length: 14 }, (_, index) => [`q${index}`, { type: 'string', title: `Pergunta ${index + 1}` }]));
    await open({ form: { type: 'object', properties } });
    expect(step('Parte 1 de 3')).toBeInTheDocument();
    expect(screen.getAllByRole('textbox').length).toBeLessThan(7);
  });

  it('teclado e preenchimento automático certos para cada pergunta', async () => {
    await open({ form: { type: 'object', properties: { fone: { type: 'string', 'x-kind': 'phone', title: 'Telefone' }, mail: { type: 'string', 'x-kind': 'email', format: 'email', title: 'E-mail' }, emergencia: { type: 'string', 'x-kind': 'phone', title: 'Telefone de emergência' } } } });
    expect(screen.getByLabelText('Telefone')).toHaveAttribute('inputmode', 'tel');
    expect(screen.getByLabelText('Telefone')).toHaveAttribute('autocomplete', 'tel-national');
    expect(screen.getByLabelText('E-mail')).toHaveAttribute('type', 'email');
    expect(screen.getByLabelText('Telefone de emergência')).toHaveAttribute('autocomplete', 'off');
  });

  it('alertas nunca aparecem para o paciente, nem se o formulário os trouxer', async () => {
    const form = { ...schema, properties: { ...schema.properties, sol: { ...schema.properties.sol, 'x-alert': { when: [true], label: 'Sol recente' } } } };
    const { press, calls } = await open({ form, draft: { objetivo: 'Manchas', remedio: false, sol: true } });
    await press('Revisar respostas');
    expect(document.body).not.toHaveTextContent(/alerta|Sol recente|aten[çc][ãa]o/i);
    expect(calls.some(({ url }) => url.includes('anamnesis-alerts'))).toBe(false);
  });
});

describe('respostas e alertas na clínica', () => {
  const patient = { id: 'p1', fullName: 'Marina Alves', phone: null, email: null, birthDate: null, createdAt: '2026-09-29T10:00:00Z' };
  const alert = (field: string, extra = {}) => ({ formId: 'pa1', formTitle: 'Anamnese geral', submittedAt: '2026-12-20T14:00:00Z', field, title: 'Está grávida?', answer: 'Sim', label: 'Gestante', ...extra });
  const alerts = [alert('gestante'), alert('sol', { title: 'Tomou sol forte?', label: null })];
  const routes: Routes = {
    'GET /api/patients': () => [patient], 'GET /api/patients/p1': () => patient, 'GET /api/patients/p1/history': () => ({ patient, events: [], pending: [] }),
    'GET /api/patients/p1/removal': () => ({ archived: false, action: 'archive', records: {}, pending: [], openBalanceCents: 0, anamnesisLinks: 0 }), 'GET /api/patients/p1/anamnesis-alerts': () => ({ alerts }),
  };

  it('no topo da ficha, em qualquer aba: fechado com os nomes, aberto com a resposta e o link dela', async () => {
    stubSession('professional', routes);
    renderAt('/pacientes/p1?aba=cadastro');
    const toggle = await screen.findByRole('button', { name: /2 alertas da anamnese: Gestante, Tomou sol forte\? Sim/ });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await userEvent.click(toggle);
    const region = within(screen.getByRole('region', { name: 'Alertas da anamnese' }));
    expect(region.getByText('Está grávida?')).toHaveTextContent('Está grávida? Sim');
    expect(region.getByRole('link', { name: 'Ver respostas de Anamnese geral, 20/12/2026' })).toHaveAttribute('href', '/pacientes/p1/anamneses/pa1/respostas');
  });

  it('quem não vê dado clínico não consulta nem vê', async () => {
    const { calls } = stubSession('reception', routes);
    renderAt('/pacientes/p1');
    expect(await screen.findByRole('tab', { name: 'Resumo' })).toBeInTheDocument();
    expect(calls.some(({ url }) => url.includes('anamnesis-alerts'))).toBe(false);
    expect(screen.queryByText(/da anamnese/)).not.toBeInTheDocument();
  });

  it('falha ao carregar aparece e se repete a pedido, em vez de parecer que não há alerta', async () => {
    let broken = true;
    stubSession('professional', { ...routes, 'GET /api/patients/p1/anamnesis-alerts': () => broken ? reply(400, { error: 'Falhou.' }) : { alerts } });
    renderAt('/pacientes/p1');
    const notice = await screen.findByText(/Não foi possível conferir os alertas da anamnese/);
    broken = false;
    await userEvent.click(within(notice).getByRole('button', { name: 'Tentar novamente' }));
    expect(await screen.findByRole('button', { name: /2 alertas da anamnese/ })).toBeInTheDocument();
  });

  it('ao registrar o atendimento, já abertos', async () => {
    const item = { id: 'i1', procedureId: 'pr1', procedureName: 'Peeling', sessionsTotal: 3, sessionsPerformed: 1, sessionSchema: {} };
    stubSession('professional', { ...routes, 'GET /api/followups': () => [{ id: 'f1', patientId: 'p1', offerType: 'plan', offerId: 'o1', offerName: 'Plano', status: 'active', blocked: false, priceCents: 0, createdAt: '2026-09-29T10:00:00Z', items: [item], contracts: [], anamneses: [] }] });
    renderAt('/pacientes/p1/novo-atendimento/i1');
    expect(await screen.findByText('Gestante')).toBeVisible();
    expect(screen.getByRole('button', { name: '2 alertas da anamnese' })).toHaveAttribute('aria-expanded', 'true');
  });

  it('a página de respostas começa pelos alertas e separa por seção; o que ficou em branco é dito', async () => {
    const withAlert = { ...schema, properties: { ...schema.properties, sol: { ...schema.properties.sol, 'x-alert': { when: [true], label: 'Sol recente' } } } };
    stubSession('professional', { ...routes, 'GET /api/patient-anamneses/pa1': () => ({ id: 'pa1', title: 'Anamnese geral', submittedAt: '2026-12-20T14:00:00Z', schemaSnapshot: withAlert, answers: { objetivo: 'Manchas', remedio: false, sol: true } }) });
    renderAt('/pacientes/p1/anamneses/pa1/respostas');
    const sheet = within(await screen.findByRole('article', { name: 'Respostas de Anamnese geral' }));
    expect(sheet.getAllByRole('heading', { level: 3 }).map((heading) => heading.textContent?.trim())).toEqual(['1 resposta pede atenção', 'O que você procura', 'Sua saúde', 'Sua pele']);
    expect(sheet.getByText('Sol recente')).toBeInTheDocument();
    expect(answerOf('O que você já teve?')).toHaveTextContent('Não respondida');
    expect(answerOf('Tomou sol forte?')).toHaveTextContent('Sim (alerta)');
    expect(sheet.queryByRole('button', { name: /Alterar/ })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Imprimir/ })).toBeEnabled();
  });

  it('preencher na clínica tem as mesmas etapas e revisão, sem sugerir os dados de quem trabalha nela', async () => {
    const event = { type: 'anamnesis', at: '2026-12-01T10:00:00Z', title: 'Anamnese geral', details: { id: 'pa2', title: 'Anamnese geral', titleSnapshot: 'Anamnese geral', submittedAt: null, schemaSnapshot: schema } };
    const { called } = stubSession('professional', { ...routes, 'GET /api/patients/p1/history': () => ({ patient, events: [event], pending: [] }), 'POST /api/patient-anamneses/pa2/answers': () => ({}) });
    renderAt('/pacientes/p1/anamneses/pa2');
    const user = userEvent.setup(), goal = await screen.findByLabelText(/O que você quer cuidar/);
    expect(goal).toHaveAttribute('autocomplete', 'off');
    await user.type(goal, 'Manchas{Enter}');
    await user.click(screen.getByRole('radio', { name: 'Não' }));
    await user.click(screen.getByRole('button', { name: 'Continuar' }));
    await user.click(screen.getByRole('radio', { name: 'Sim' }));
    await user.click(screen.getByRole('button', { name: 'Revisar respostas' }));
    await user.click(screen.getByRole('button', { name: 'Salvar respostas' }));
    await waitFor(() => expect(called('POST', '/api/patient-anamneses/pa2/answers')[0]?.body).toEqual({ answers: { objetivo: 'Manchas', remedio: false, sol: true } }));
  });
});
