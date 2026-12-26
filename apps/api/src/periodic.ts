/** As rotinas de fundo da API: a mesma regra de quando rodar e de como parar. */
import { logger } from './logger';

/**
 * Primeira rodada após `initialDelayMs`, as seguintes no intervalo, nunca duas ao mesmo tempo no processo. A falha de
 * uma rodada vira `errorEvent`, só com o nome do erro, e não impede a seguinte. Devolve como parar.
 */
export function schedulePeriodically({ errorEvent, initialDelayMs, intervalMs, run }: {
  errorEvent: string; initialDelayMs: number; intervalMs: number; run: () => Promise<unknown>;
}) {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      await run();
    } catch (error) {
      logger.error(errorEvent, { error: error instanceof Error ? error.name : 'desconhecido' });
    } finally {
      running = false;
    }
  };
  const first = setTimeout(tick, initialDelayMs);
  const every = setInterval(tick, intervalMs);
  // Os temporizadores não seguram o processo aberto.
  first.unref();
  every.unref();
  return () => {
    clearTimeout(first);
    clearInterval(every);
  };
}
