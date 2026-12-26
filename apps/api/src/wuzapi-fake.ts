/** WuzAPI de mentira para os testes de integração. */

export const ADMIN_TOKEN = 'admin-token-de-teste';
export const QR = 'data:image/png;base64,iVBORw0KGgo=';

type Outcome = 'ok' | 'refused' | 'slow' | 'maybe';
type Instance = { id: string; token: string; name: string; connected: boolean; loggedIn: boolean; passkeyPending: boolean; qr: boolean };

/** WuzAPI de mentira, por HTTP, com as respostas do 1.1.2. */
export const fake = {
  instances: new Map<string, Instance>(),
  created: [] as Array<Record<string, unknown>>,
  deleted: [] as string[],
  sent: [] as Array<{ instance: string; phone: string; body: string }>,
  down: false,
  /** Como os envios terminam; `outcomes` vale antes, um por envio. */
  send: 'ok' as Outcome,
  outcomes: [] as Outcome[],
  /** Números consultados, como chegaram, e o que o WhatsApp responde. */
  checks: [] as string[][],
  checkFails: false,
  /** Roda antes de responder à consulta do número: o que muda entre a consulta e o envio. */
  beforeCheck: null as null | (() => Promise<unknown>),
  /** Roda com o envio em andamento, antes da resposta. */
  beforeSend: null as null | (() => Promise<unknown>),
  answer: (forms: string[]): string | null => `${forms[0]!.slice(1)}@s.whatsapp.net`,
  reset() {
    this.instances.clear();
    this.created = [];
    this.deleted = [];
    this.sent = [];
    this.down = false;
    this.send = 'ok';
    this.outcomes = [];
    this.checks = [];
    this.checkFails = false;
    this.beforeCheck = null;
    this.beforeSend = null;
    this.answer = (forms) => `${forms[0]!.slice(1)}@s.whatsapp.net`;
  },
  of(tenantId: string) {
    return [...this.instances.values()].find((instance) => instance.name === `clinicare-${tenantId}`)!;
  },
};

const reply = (data: unknown, status = 200) => Response.json({ code: status, data, success: status < 300 }, { status });
const refuse = (status: number, error: string) => Response.json({ code: status, error, success: false }, { status });

export async function handleWuzapi(request: Request) {
  const { pathname } = new URL(request.url);
  if (fake.down) return refuse(503, 'fora do ar');
  if (pathname.startsWith('/admin/')) {
    if (request.headers.get('authorization') !== ADMIN_TOKEN) return refuse(401, 'unauthorized');
    if (request.method === 'POST' && pathname === '/admin/users') {
      const body = await request.json() as { name: string; token: string };
      const id = crypto.randomUUID().replaceAll('-', '');
      fake.created.push(body);
      fake.instances.set(id, { id, token: body.token, name: body.name, connected: false, loggedIn: false, passkeyPending: false, qr: true });
      return reply({ id }, 201);
    }
    const id = pathname.match(/^\/admin\/users\/([^/]+)\/full$/)?.[1];
    if (request.method !== 'DELETE' || !id || !fake.instances.delete(id)) return refuse(404, 'user not found');
    fake.deleted.push(id);
    return reply({});
  }
  const instance = [...fake.instances.values()].find((row) => row.token === request.headers.get('token'));
  if (!instance) return refuse(401, 'unauthorized');
  if (pathname === '/session/connect') {
    if (instance.connected) return refuse(500, 'already connected');
    instance.connected = true;
    return reply({});
  }
  if (pathname === '/session/status') {
    const { connected, loggedIn, passkeyPending } = instance;
    return reply({ connected, loggedIn, passkeyPending, jid: loggedIn ? '558599990000:12@s.whatsapp.net' : '', token: instance.token });
  }
  if (pathname === '/session/qr') return reply({ QRCode: instance.qr ? QR : '' });
  if (pathname === '/session/logout') {
    if (!instance.loggedIn) return refuse(500, 'could not disconnect as it was not connected');
    instance.connected = instance.loggedIn = false;
    return reply({});
  }
  if (pathname === '/user/check') {
    const { Phone } = await request.json() as { Phone: string[] };
    fake.checks.push(Phone);
    await fake.beforeCheck?.();
    if (fake.checkFails) return refuse(500, 'failed to check if users are on WhatsApp: info query returned status 400');
    const jid = fake.answer(Phone);
    // Como o 1.1.2: número sem conta não vem na lista.
    return reply({ Users: jid ? [{ Query: Phone[0], IsInWhatsapp: true, JID: jid, VerifiedName: '' }] : null });
  }
  if (pathname === '/chat/send/text') {
    const { Phone, Body } = await request.json() as { Phone: string; Body: string };
    await fake.beforeSend?.();
    const outcome = fake.outcomes.shift() ?? fake.send;
    if (outcome === 'refused') return refuse(500, 'failed to send message: server returned error 479');
    // O WuzAPI desistiu de esperar o WhatsApp: a mensagem pode ter saído.
    if (outcome === 'maybe') return refuse(500, 'error sending message: message send timed out');
    // Responde tarde demais e não entra em `sent`, que já pode ser o do teste seguinte.
    if (outcome === 'slow') {
      await Bun.sleep(600);
      return reply({ Details: 'Sent' });
    }
    fake.sent.push({ instance: instance.id, phone: Phone, body: Body });
    return reply({ Details: 'Sent' });
  }
  return refuse(404, 'not found');
}
