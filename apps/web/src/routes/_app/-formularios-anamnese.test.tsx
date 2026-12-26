import '@testing-library/jest-dom/vitest';
import { ANAMNESIS_TEMPLATES } from '@clinicare/config/anamnesis-templates';
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderAt, stubSession, type Routes } from '@/test-session';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const form = {
  id: 'a1', title: 'Anamnese facial', description: 'Leva 5 minutos.', validityMonths: 12, procedureIds: [],
  versions: [{ version: 1, origin: 'created', schema: {
    type: 'object', required: ['pele_a1b2'], 'x-propertyOrder': ['pele_a1b2', 'qual_c3d4', 'sol_e5f6'], 'x-sections': [{ id: 'um', title: 'Sua pele' }, { id: 'dois', title: 'Cuidados' }],
    properties: {
      pele_a1b2: { type: 'string', 'x-kind': 'choice', title: 'Tipo de pele', enum: ['Seca', 'Oleosa', 'Mista'], 'x-section': 'um' },
      qual_c3d4: { type: 'string', title: 'O que usa?', 'x-section': 'um', 'x-visibleWhen': { field: 'pele_a1b2', equals: 'Oleosa' } },
      sol_e5f6: { type: 'boolean', 'x-kind': 'boolean', title: 'Tomou sol?', 'x-section': 'dois' },
    },
  } }],
};
type Saved = { title: string; description?: string; validityMonths: number; schema: { properties: Record<string, Record<string, unknown>>; 'x-propertyOrder': string[]; 'x-sections'?: { id: string; title: string }[] } };

function open(path: string, routes: Routes = {}) {
  const session = stubSession('admin', { 'GET /api/anamneses': () => [form], 'POST /api/anamneses/a1/versions': () => ({}), 'POST /api/anamneses': () => ({ id: 'a2', title: 'x', versions: [] }), 'PATCH /api/anamneses/a1': () => ({}), ...routes });
  return { ...session, router: renderAt(path), user: userEvent.setup() };
}
const field = (name: string) => within(screen.getByRole('group', { name: `Campo ${name}` }));
const openField = async (user: ReturnType<typeof userEvent.setup>, name: string) => user.click(field(name).getByRole('button', { expanded: false, name: new RegExp(`^${name.replace('?', '\\?')}`) }));
const order = () => within(screen.getByRole('region', { name: 'Campos do formulário' })).getAllByRole('group', { name: /^Campo / }).map((group) => group.getAttribute('aria-label')!.slice(6));

describe('editor com seções', () => {
  it('reordena só com o teclado, atravessa a seção, mantém o foco e anuncia', async () => {
    const { user } = open('/formularios-anamnese/a1');
    const down = await screen.findByRole('button', { name: 'Mover Tipo de pele para baixo' });
    down.focus();
    await user.keyboard('{Enter}');
    expect(order()).toEqual(['O que usa?', 'Tipo de pele', 'Tomou sol?']);
    expect(screen.getByRole('button', { name: 'Mover Tipo de pele para baixo' })).toHaveFocus();
    expect(screen.getByText('Tipo de pele agora é o 2º de 2 em Sua pele.')).toHaveAttribute('role', 'status');
    await user.keyboard('{Enter}');
    expect(within(screen.getByRole('region', { name: 'Seção Cuidados' })).getAllByRole('group', { name: /^Campo / })).toHaveLength(2);
    screen.getByRole('button', { name: 'Arraste para reordenar Tomou sol?' }).focus();
    await user.keyboard('{ArrowUp}');
    expect(order()).toEqual(['O que usa?', 'Tomou sol?', 'Tipo de pele']);
    expect(screen.getByRole('button', { name: 'Arraste para reordenar Tomou sol?' })).toHaveFocus();
  });

  it('nome novo num campo salvo mantém o identificador; alerta, opção renomeada e condição seguem juntos', async () => {
    const { user, called } = open('/formularios-anamnese/a1');
    await screen.findByRole('region', { name: 'Seção Sua pele' });
    await openField(user, 'Tipo de pele');
    const name = screen.getByLabelText('Nome', { selector: 'input' });
    await user.clear(name);
    await user.type(name, 'Como é a sua pele?');
    await user.click(within(screen.getByRole('group', { name: 'Alerta de Como é a sua pele?' })).getByRole('checkbox', { name: 'Oleosa' }));
    await user.type(screen.getByLabelText(/Como aparece na ficha/), 'Pele oleosa');
    const option = screen.getByLabelText('Opção 2');
    await user.clear(option);
    await user.type(option, 'Muito oleosa{Tab}');
    await user.click(screen.getByRole('button', { name: 'Salvar alterações' }));
    await waitFor(() => expect(called('POST', '/api/anamneses/a1/versions')).toHaveLength(1));
    const { schema } = called('POST', '/api/anamneses/a1/versions')[0]!.body as Saved;
    expect(schema['x-propertyOrder']).toEqual(['pele_a1b2', 'qual_c3d4', 'sol_e5f6']);
    expect(schema.properties.pele_a1b2).toMatchObject({ title: 'Como é a sua pele?', enum: ['Seca', 'Muito oleosa', 'Mista'], 'x-section': 'um', 'x-alert': { when: ['Muito oleosa'], label: 'Pele oleosa' } });
    expect(schema.properties.qual_c3d4!['x-visibleWhen']).toEqual({ field: 'pele_a1b2', equals: 'Muito oleosa' });
  });

  it('opção que sai avisa o que foi desligado', async () => {
    const { user } = open('/formularios-anamnese/a1');
    await screen.findByRole('region', { name: 'Seção Sua pele' });
    await openField(user, 'Tipo de pele');
    await user.click(screen.getByRole('button', { name: 'Remover opção 2' }));
    expect(await screen.findByText('“O que usa?” voltou a aparecer sempre.')).toBeInTheDocument();
  });

  it('duplicar e mover de seção pelo menu; a prévia vai para a etapa do campo aberto', async () => {
    const { user } = open('/formularios-anamnese/a1');
    await user.click(await screen.findByRole('button', { name: 'Mais ações de Tomou sol?' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Duplicar' }));
    expect(order()).toEqual(['Tipo de pele', 'O que usa?', 'Tomou sol?', 'Tomou sol? (cópia)']);
    await waitFor(() => expect(screen.getByLabelText('Nome', { selector: 'input' })).toHaveFocus());
    const preview = within(screen.getByRole('region', { name: 'Prévia do formulário' }));
    expect(preview.getByRole('heading', { name: 'Cuidados' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Mais ações de Tomou sol? (cópia)' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Sua pele' }));
    expect(order()).toEqual(['Tipo de pele', 'O que usa?', 'Tomou sol? (cópia)', 'Tomou sol?']);
    expect(preview.getByRole('heading', { name: 'Sua pele' })).toBeInTheDocument();
  });

  it('seção sem nome não é salva: a mensagem diz o que falta', async () => {
    const { user, calls } = open('/formularios-anamnese/a1');
    await user.clear(await screen.findByLabelText('Nome da seção 1'));
    await user.click(screen.getByRole('button', { name: 'Salvar alterações' }));
    expect(await screen.findByText(/se[çc][ãa]o/i, { selector: '[data-title], [data-sonner-toast] *' })).toBeInTheDocument();
    expect(calls.some(({ method }) => method === 'POST')).toBe(false);
  });
});

describe('modelos prontos', () => {
  it('a lista leva à escolha; o modelo abre no editor com o aviso de revisão e sem a descrição interna', async () => {
    const { user, called, router } = open('/formularios-anamnese'), template = ANAMNESIS_TEMPLATES[0]!;
    await user.click(await screen.findByRole('link', { name: 'Novo formulário' }));
    expect(await screen.findByText(/O profissional responsável precisa revisar/)).toBeVisible();
    expect(screen.getByRole('link', { name: 'Começar em branco' })).toHaveAttribute('href', '/formularios-anamnese/nova');
    await user.click(screen.getByRole('button', { name: `Ver prévia de ${template.title}` }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Pré-visualização' }));
    expect(dialog.getByRole('heading', { name: template.schema['x-sections']![0]!.title })).toBeInTheDocument();
    expect(dialog.queryByText(template.description)).not.toBeInTheDocument();
    await user.click(dialog.getByRole('link', { name: `Usar modelo ${template.title}` }));
    expect(await screen.findByRole('note')).toHaveTextContent('Revise antes de usar.');
    expect(router.state.location.search).toEqual({ modelo: template.id });
    expect(screen.getByLabelText(/Descrição para o paciente/)).toHaveValue('');
    await user.click(screen.getByRole('button', { name: 'Salvar formulário' }));
    await waitFor(() => expect(called('POST', '/api/anamneses')).toHaveLength(1));
    const body = called('POST', '/api/anamneses')[0]!.body as Saved;
    expect(body).toMatchObject({ title: template.title, validityMonths: template.validityMonths });
    expect(body.schema['x-sections']).toEqual(template.schema['x-sections']);
    expect(body.description ?? '').toBe('');
  });
});

describe('lista de formulários', () => {
  it('excluir pede confirmação no diálogo do app e diz o que acontece com as respostas', async () => {
    const { user, called } = open('/formularios-anamnese');
    expect(await screen.findByText(/3 campos em 2 seções, validade de 12 meses, versão 1/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Excluir Anamnese facial' }));
    const dialog = within(await screen.findByRole('dialog'));
    expect(dialog.getByText(/As respostas já enviadas continuam na ficha/)).toBeInTheDocument();
    expect(called('PATCH', '/api/anamneses/a1')).toHaveLength(0);
    await user.click(dialog.getByRole('button', { name: 'Excluir formulário' }));
    await waitFor(() => expect(called('PATCH', '/api/anamneses/a1')[0]?.body).toEqual({ active: false }));
  });

  it('sem formulários, explica e oferece o primeiro passo', async () => {
    open('/formularios-anamnese', { 'GET /api/anamneses': () => [] });
    expect(await screen.findByRole('heading', { name: 'Nenhum formulário ainda' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Novo formulário' })).toHaveAttribute('href', '/formularios-anamnese/modelos');
  });
});
