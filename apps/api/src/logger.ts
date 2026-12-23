import { createLogger, format, transports } from 'winston';

const isProduction = process.env.NODE_ENV === 'production';
const outputFormat = isProduction
  ? format.combine(format.timestamp(), format.errors({ stack: true }), format.json())
  : format.combine(
    format.timestamp({ format: 'YYYY-MM-DD HH:mm:ss' }),
    format.printf(({ timestamp, level, message, service, ...metadata }) => {
      const details = Object.entries(metadata)
        .map(([key, value]) => `${key}=${JSON.stringify(value) ?? String(value)}`)
        .join(' ');
      return `${timestamp} ${level.toUpperCase().padEnd(5)} [${service}] ${message}${details ? ` ${details}` : ''}`;
    }),
    format.colorize({ all: true }),
  );

export const logger = createLogger({
  level: process.env.LOG_LEVEL ?? 'info',
  defaultMeta: { service: 'clinicare-api' },
  format: outputFormat,
  transports: [new transports.Console()],
});

/** O link nativo de redefinição do Better Auth leva o token no caminho, que não vai para log. */
export const redactPath = (path: string) => path.replace(/(\/reset-password\/)[^/]+/, '$1:token');

export async function logApiRequest(
  context: { req: { method: string; url: string }; res: Response },
  next: () => Promise<void>,
) {
  const startedAt = performance.now();
  await next();
  const fields = {
    method: context.req.method,
    path: redactPath(new URL(context.req.url).pathname),
    status: context.res.status,
    durationMs: Math.round((performance.now() - startedAt) * 100) / 100,
  };
  if (fields.status >= 500) logger.error('api.request.failed', fields);
  else if (fields.status >= 400) logger.warn('api.request.failed', fields);
  else logger.info('api.request.completed', fields);
}
