import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ClinicLogo } from '@/components/ClinicLogo';
import { UserAvatar } from '@/components/UserAvatar';
import type { ClinicRole } from '@/lib/permissions';
import { jpegFile, pngFile, stubCanvas } from '@/test-images';
import { accountFor, renderAt, reply, stubSession, type Routes } from '@/test-session';

let canvas: ReturnType<typeof stubCanvas>;
beforeEach(() => {
  canvas = stubCanvas();
  // O jsdom não tem URLs de blob.
  URL.createObjectURL = () => 'blob:previa';
  URL.revokeObjectURL = () => undefined;
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

/** Conta cujas imagens mudam conforme a API falsa recebe envios e remoções. */
function settings(role: ClinicRole, start: { photoUrl?: string; logoUrl?: string } = {}, routes: Routes = {}) {
  const images = { photoUrl: start.photoUrl ?? null, logoUrl: start.logoUrl ?? null } as { photoUrl: string | null; logoUrl: string | null };
  const account = accountFor(role);
  const session = stubSession(role, {
    'GET /api/auth/me': () => ({ ...account, user: { ...account.user, photoUrl: images.photoUrl }, tenant: { ...account.tenant, logoUrl: images.logoUrl } }),
    'PUT /api/auth/me/photo': () => { images.photoUrl = '/api/users/u1/photo?v=2'; return { photoUrl: images.photoUrl }; },
    'DELETE /api/auth/me/photo': () => { images.photoUrl = null; return { photoUrl: null }; },
    'PUT /api/clinic/logo': () => { images.logoUrl = '/api/clinic/logo?v=2'; return { logoUrl: images.logoUrl }; },
    'DELETE /api/clinic/logo': () => { images.logoUrl = null; return { logoUrl: null }; },
    ...routes,
  });
  renderAt('/configuracoes?tab=account');
  return session;
}
const upload = async (label: string, file: File) => { fireEvent.change(await screen.findByLabelText(label), { target: { files: [file] } }); };
const imagesIn = (container: ParentNode, src: string) => [...container.querySelectorAll('img')].filter((image) => image.getAttribute('src') === src);

describe('Configurações > logo e foto', () => {
  it.each(['professional', 'reception'] as const)('%s cuida só da própria foto', async (role) => {
    settings(role);
    expect(await screen.findByRole('button', { name: 'Enviar foto' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /logo/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Remover foto' })).not.toBeInTheDocument();
  });

  it('envia a foto recortada, nunca o arquivo original, e mostra no menu', async () => {
    const { called } = settings('reception');
    const user = userEvent.setup();
    const original = jpegFile(4000, 3000);
    await upload('Selecionar foto', original);
    const dialog = await screen.findByRole('dialog', { name: 'Enquadrar sua foto' });
    await user.click(within(dialog).getByRole('button', { name: 'Salvar foto' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    const [sent] = called('PUT', '/api/auth/me/photo');
    expect(sent!.body).toBeInstanceOf(Blob);
    expect(sent!.body).not.toBe(original);
    expect((sent!.body as Blob).type).toBe('image/webp');
    expect(await (sent!.body as Blob).text()).not.toContain('GPS-SECRETO');
    expect(canvas.encoded).toEqual([{ width: 512, height: 512 }]);
    expect(imagesIn(document.querySelector('.profile-row')!, '/api/users/u1/photo?v=2')).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Trocar foto' })).toHaveFocus();
  });

  it('enquadra pelo teclado, pelos botões e por arraste', async () => {
    settings('professional');
    await upload('Selecionar foto', jpegFile(1200, 900));
    const dialog = await screen.findByRole('dialog');
    const user = userEvent.setup();
    const area = within(dialog).getByRole('group', { name: 'Enquadramento da foto' }), status = within(dialog).getByRole('status');
    expect(status).toHaveTextContent('Zoom 100%, centro em 50% da largura e 50% da altura.');
    area.focus();
    await user.keyboard('{+}{ArrowRight}');
    expect(status).toHaveTextContent('Zoom 110%, centro em 47% da largura e 50% da altura.');
    await user.click(within(dialog).getByRole('button', { name: 'Mover para a esquerda' }));
    await user.click(within(dialog).getByRole('button', { name: 'Diminuir zoom' }));
    expect(status).toHaveTextContent('Zoom 100%, centro em 50% da largura e 50% da altura.');
    fireEvent.change(within(dialog).getByRole('slider', { name: 'Zoom' }), { target: { value: '2' } });
    expect(status).toHaveTextContent('Zoom 200%');
    vi.spyOn(area, 'getBoundingClientRect').mockReturnValue({ width: 200, height: 200 } as DOMRect);
    fireEvent.pointerDown(area, { pointerId: 1, clientX: 100, clientY: 100 });
    fireEvent.pointerMove(area, { pointerId: 1, clientX: 100, clientY: 60 });
    fireEvent.pointerUp(area, { pointerId: 1 });
    expect(status).toHaveTextContent('centro em 50% da largura e 60% da altura.');
  });

  it('arquivo recusado explica o motivo e não abre o editor', async () => {
    const { called } = settings('professional');
    await upload('Selecionar foto', new File(['<svg xmlns="http://www.w3.org/2000/svg"/>'], 'a.svg', { type: 'image/svg+xml' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Arquivos SVG não são aceitos');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(called('PUT', '/api/auth/me/photo')).toHaveLength(0);
    expect(screen.getByRole('button', { name: 'Enviar foto' })).toBeEnabled();
  });

  it('falha no envio mantém o enquadramento e o motivo, e deixa tentar de novo', async () => {
    let failures = 1;
    const { called } = settings('professional', {}, { 'PUT /api/auth/me/photo': () => failures-- > 0 ? reply(503, { error: 'Não foi possível acessar o armazenamento de imagens. Tente novamente.', code: 'IMAGE_STORAGE_UNAVAILABLE' }) : { photoUrl: '/api/users/u1/photo?v=3' } });
    const user = userEvent.setup();
    await upload('Selecionar foto', jpegFile(1200, 900));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Aumentar zoom' }));
    await user.click(within(dialog).getByRole('button', { name: 'Salvar foto' }));
    expect(await within(dialog).findByText(/armazenamento de imagens/)).toBeInTheDocument();
    expect(within(dialog).getByRole('status')).toHaveTextContent('Zoom 110%');
    await user.click(within(dialog).getByRole('button', { name: 'Salvar foto' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(called('PUT', '/api/auth/me/photo')).toHaveLength(2);
  });

  it('o admin confere e envia a logo inteira, e depois remove', async () => {
    canvas.decoded = { width: 1800, height: 300 };
    const { called } = settings('admin');
    const user = userEvent.setup();
    await upload('Selecionar logo', pngFile(1800, 300));
    const dialog = await screen.findByRole('dialog', { name: 'Conferir a logo' });
    expect(await within(dialog).findByRole('img', { name: 'Prévia da logo de Clínica Essenza' })).toHaveAttribute('src', 'blob:previa');
    await user.click(within(dialog).getByRole('button', { name: 'Salvar logo' }));
    await user.click(await screen.findByRole('button', { name: 'Remover logo' }));
    expect(canvas.encoded).toEqual([{ width: 1024, height: 171 }]);
    expect(called('PUT', '/api/clinic/logo')[0]!.body).toBeInstanceOf(Blob);
    expect(imagesIn(document.querySelector('.clinic-switch')!, '/api/clinic/logo?v=2')).toHaveLength(1);
    await user.click(within(await screen.findByRole('dialog', { name: 'Remover a logo?' })).getByRole('button', { name: 'Remover logo' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(called('DELETE', '/api/clinic/logo')).toHaveLength(1);
    expect(document.querySelector('.clinic-switch .clinic-avatar')).toHaveTextContent('CE');
    expect(screen.getByRole('button', { name: 'Enviar logo' })).toHaveFocus();
  });
});

describe('onde as imagens aparecem', () => {
  it('sem imagem, ou se ela falhar, voltam as iniciais; uma imagem nova tenta de novo', () => {
    const { container, rerender } = render(<><ClinicLogo name="Clínica Essenza" src="/logo?v=1" /><UserAvatar name="Dra. Paula" src="/foto?v=1" /></>);
    const [logo, photo] = [...container.querySelectorAll('img')];
    fireEvent.load(logo!);
    expect(container.querySelector('.clinic-logo')).toHaveAttribute('data-plate', 'light');
    fireEvent.error(logo!);
    fireEvent.error(photo!);
    expect(container.querySelectorAll('img')).toHaveLength(0);
    expect(container).toHaveTextContent('CEDP');
    rerender(<><ClinicLogo name="Clínica Essenza" src="/logo?v=2" /><UserAvatar name="Dra. Paula" src={null} /></>);
    expect(imagesIn(container, '/logo?v=2')).toHaveLength(1);
    expect(container).toHaveTextContent('DP');
  });

  it('a logo sozinha tem nome acessível, com ou sem imagem', () => {
    const { rerender } = render(<ClinicLogo name="Essenza" src="/logo?v=1" alt="Essenza" />);
    expect(screen.getByRole('img', { name: 'Essenza' })).toHaveAttribute('src', '/logo?v=1');
    rerender(<ClinicLogo name="Essenza" src={null} alt="Essenza" />);
    expect(screen.getByRole('img', { name: 'Essenza' })).toHaveTextContent('E');
  });

  it('a escolha de quem atende mostra as fotos e grava a pessoa escolhida', async () => {
    const start = new Date(Date.now() - 86_400_000).toISOString();
    const { called } = stubSession('reception', {
      'GET /api/patients': () => [{ id: 'p1', fullName: 'Marina Alves', phone: '11999990000', email: null, createdAt: start }],
      'GET /api/appointments': () => [{ id: 'a1', patientId: 'p1', professionalUserId: 'u2', startsAt: start, endsAt: new Date(Date.parse(start) + 1_800_000).toISOString(), status: 'planned', items: [{ id: 'i1', procedureId: 'pr1', procedureName: 'Peeling', confirmationStatus: 'pending', quantity: 1, minutesEach: 30 }] }],
      'GET /api/professionals': () => [{ id: 'u1', name: 'Dra. Paula', photoUrl: '/api/users/u1/photo?v=1' }, { id: 'u2', name: 'Dr. Caio', photoUrl: null }],
      'PATCH /api/appointments/a1': () => ({ id: 'a1' }),
    });
    const user = userEvent.setup();
    renderAt('/agenda');
    await user.click(await screen.findByRole('button', { name: 'Abrir agendamento' }));
    const select = await screen.findByRole('combobox', { name: 'Quem atende (opcional)' });
    await waitFor(() => expect(select).toHaveTextContent('Dr. Caio'));
    select.focus();
    await user.keyboard('{Enter}');
    const options = await screen.findAllByRole('option');
    expect(options.map((option) => option.textContent)).toEqual(['Sem profissional definido', 'Dra. Paula', 'DCDr. Caio']);
    expect(imagesIn(options[1]!, '/api/users/u1/photo?v=1')).toHaveLength(1);
    await user.click(options[1]!);
    expect(select).toHaveTextContent('Dra. Paula');
    await user.click(screen.getByRole('button', { name: 'Salvar alterações' }));
    await waitFor(() => expect(called('PATCH', '/api/appointments/a1')[0]?.body).toMatchObject({ professionalUserId: 'u1' }));
  });

  it('o convite mostra a logo da clínica e mantém a marca Clínicare', async () => {
    const invitation = { clinicName: 'Clínica Essenza', logoUrl: '/public/invitations/abc/logo?v=1', email: 'nova@example.com', role: 'reception', expiresAt: '2027-01-10T12:00:00Z', accountExists: false };
    stubSession('reception', { 'GET /api/auth/get-session': () => null, 'GET /public/invitations/abc': () => invitation });
    renderAt('/convite/abc');
    await screen.findByRole('heading', { name: 'Convite para a equipe de Clínica Essenza' });
    const [logo] = imagesIn(document, invitation.logoUrl);
    expect(logo).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Clínicare' })).toBeInTheDocument();
    fireEvent.error(logo!);
    expect(screen.getByText('CE')).toBeInTheDocument();
  });
});
