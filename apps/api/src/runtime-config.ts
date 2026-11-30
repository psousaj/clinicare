import { parsePort } from '@clinicare/config';

export function resolveApiPort(value: string | undefined): number {
  return parsePort(value, 'API_PORT', 3000);
}

export function resolveWebPort(value: string | undefined, apiPort: number): number {
  const webPort = parsePort(value, 'WEB_PORT', 5173);
  if (webPort === apiPort) throw new Error('WEB_PORT não pode colidir com API_PORT.');
  return webPort;
}
