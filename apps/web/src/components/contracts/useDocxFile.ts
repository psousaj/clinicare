import { useRef, useState } from 'react';
import { useEntitlements } from '@/lib/entitlements';
import { docxProblem } from './contract';

/** O .docx escolhido, já conferido. Um arquivo que não serve não fica na tela: só o motivo. */
export function useDocxFile() {
  const checkVariables = useEntitlements().has('contracts.generation');
  const [file, setFile] = useState<File | null>(null), [error, setError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  // Nome do arquivo recusado, para quem precisa contar depois que ele ficou de fora.
  const [rejected, setRejected] = useState<string | null>(null);
  const latest = useRef<File | null>(null);
  return {
    file, error, checking, rejected, setError,
    /** `true` se o arquivo serviu. Escolher outro durante a conferência descarta esta. */
    async choose(chosen: File) {
      latest.current = chosen;
      setChecking(true);
      const problem = await docxProblem(chosen, checkVariables).catch(() => 'Não foi possível ler este arquivo. Escolha de novo.');
      if (latest.current !== chosen) return false;
      setChecking(false);
      setError(problem);
      setFile(problem ? null : chosen);
      setRejected(problem ? chosen.name : null);
      return problem === null;
    },
    remove() { latest.current = null; setFile(null); setError(null); setChecking(false); setRejected(null); },
  };
}
