import { useEffect, useState } from 'react';

const CLOCK_MS = 30_000;
/** O "agora" da tela anda com o relógio, não só quando a consulta volta. */
export function useNow() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => { const timer = setInterval(() => setNow(new Date()), CLOCK_MS); return () => clearInterval(timer); }, []);
  return now;
}
