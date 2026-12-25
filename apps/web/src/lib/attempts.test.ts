import { QueryClient } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { accountQuery, registerPayment } from './queries';

afterEach(() => { vi.unstubAllGlobals(); });

describe('chave do pagamento entre contas', () => {
  const body = { followupId: 'f1', amountCents: 100, method: 'pix' as const };
  const account = (tenant: string, user: string) => ({ tenant: { id: tenant, name: tenant }, user: { id: user, name: user, email: 'a@b.c' } }) as never;
  /** Envia sem resposta e devolve a chave que foi junto. */
  async function lostKey(client: QueryClient, appointmentId?: string) {
    const send = vi.fn(async (_url: string, _init?: RequestInit): Promise<Response> => { throw new TypeError('Failed to fetch'); });
    vi.stubGlobal('fetch', send);
    await expect(registerPayment(client, { ...body, ...(appointmentId && { appointmentId }) })).rejects.toThrow('Sem conexão');
    return (JSON.parse(send.mock.calls[0]![1]!.body as string) as { idempotencyKey: string }).idempotencyKey;
  }
  it('repete enquanto a conta é a mesma e não passa para outro usuário, outra clínica ou outra sessão', async () => {
    const client = new QueryClient();
    client.setQueryData(accountQuery.queryKey, account('t1', 'u1'));
    const first = await lostKey(client);
    expect(await lostKey(client)).toBe(first);
    client.setQueryData(accountQuery.queryKey, account('t1', 'u2'));
    expect(await lostKey(client)).not.toBe(first);
    client.setQueryData(accountQuery.queryKey, account('t2', 'u1'));
    expect(await lostKey(client)).not.toBe(first);
    client.clear();
    client.setQueryData(accountQuery.queryKey, account('t1', 'u1'));
    expect(await lostKey(client)).not.toBe(first);
  });

  it('muda com o agendamento: a API recusa a mesma chave para outro', async () => {
    const client = new QueryClient();
    const loose = await lostKey(client), first = await lostKey(client, 'a1');
    expect(first).not.toBe(loose);
    expect(await lostKey(client, 'a2')).not.toBe(first);
    expect(await lostKey(client, 'a1')).toBe(first);
  });
});
