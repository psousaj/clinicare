import { Copy, Plus } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { VARIABLE_GROUPS, variableSnippet, type ContractVariable } from '@/components/contract-editor/variables';
import { copyTextToClipboard } from '@/lib/clipboard';

/**
 * Tudo o que o contrato pode preencher sozinho, sempre disponível. Com `onInsert`, o clique põe a variável no cursor do editor
 * (`false` se não havia onde); sem ele, copia o código para colar no Word.
 */
export function ContractVariables({ onInsert, disabled }: { onInsert?: (text: string) => boolean; disabled?: boolean }) {
  const [done, setDone] = useState('');
  async function use({ key, label }: ContractVariable) {
    const text = variableSnippet(key);
    if (onInsert) {
      if (onInsert(text)) setDone(`${label}: entrou no contrato.`);
      else toast.warning('Clique no contrato, no ponto onde a variável deve entrar, e tente de novo.');
    } else if (await copyTextToClipboard(text)) setDone(`${label}: copiado. Agora cole no Word.`);
    else toast.info(`Não copiou sozinho. Escreva no Word: ${text}`);
  }
  return (
    <aside className="contract-variables" aria-labelledby="contract-variables-title">
      <h2 id="contract-variables-title">Variáveis</h2>
      <p>{onInsert ? 'Clique no contrato e escolha o que entra ali. Cada contrato gerado sai com os dados do paciente.' : 'Copie e cole no seu arquivo do Word. Cada contrato gerado sai com os dados do paciente.'}</p>
      <p role="status" className="contract-variables-done">{done}</p>
      <div className="contract-variable-groups">
        {VARIABLE_GROUPS.map(({ context, label, variables }) => (
          <div key={context} role="group" aria-labelledby={`contract-variables-${context}`}>
            <h3 id={`contract-variables-${context}`}>{label}</h3>
            {variables.map((variable) => (
              <button
                key={variable.key} type="button" disabled={disabled}
                // Não tira o foco nem a seleção do documento: a inserção vai para o cursor atual.
                onMouseDown={onInsert && ((event) => event.preventDefault())}
                onClick={() => void use(variable)}
              >
                <span>{variable.label}{!onInsert && <code>{variableSnippet(variable.key)}</code>}</span>
                {onInsert ? <Plus aria-hidden="true" /> : <Copy aria-hidden="true" />}
              </button>
            ))}
          </div>
        ))}
      </div>
      <p className="contract-variables-hint">Se faltar o CPF ou a data de nascimento no cadastro do paciente, o contrato só é gerado depois de completar. Sem data de aplicação, o espaço fica em branco.</p>
    </aside>
  );
}
