import { Building2, CalendarDays, Check, ChevronDown, ClipboardList, Copy, Plus, Search, Stethoscope, UserRound, Wallet, type LucideIcon } from 'lucide-react';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { toast } from 'sonner';
import type { ContractDocxEditorApi } from '@/components/contract-editor/ContractDocxEditor';
import { CONTRACT_VARIABLE_GROUPS, searchVariables, usedVariables, type ContractVariable, type ContractVariableGroup } from '@/components/contract-editor/variables';
import { Button } from '@/components/ui/button';
import { copyTextToClipboard } from '@/lib/clipboard';

type GroupId = ContractVariableGroup['id'];
const ICONS: Record<GroupId, LucideIcon> = { paciente: UserRound, clinica: Building2, profissional: Stethoscope, contratacao: ClipboardList, valores: Wallet, datas: CalendarDays };
const NO_CURSOR = 'contract-variable-cursor';

/**
 * Tudo o que o contrato pode preencher sozinho. No editor, o clique põe a variável no cursor e as já usadas ficam marcadas;
 * sem ele (`mode="copy"`), o clique copia o código para colar no Word.
 */
export function ContractVariables({ mode, api = null }: { mode: 'insert' | 'copy'; api?: ContractDocxEditorApi | null }) {
  const id = useId();
  const [query, setQuery] = useState(''), [done, setDone] = useState('');
  const search = useRef<HTMLInputElement>(null);
  const [open, toggle] = useOpenGroups();
  const used = useUsedVariables(api);
  const inserting = mode === 'insert', searching = query.trim() !== '';
  const groups = searching ? searchVariables(query) : CONTRACT_VARIABLE_GROUPS;
  const found = groups.reduce((total, { variables }) => total + variables.length, 0);

  async function use({ label, snippet }: ContractVariable) {
    if (inserting) {
      if (api?.insert(snippet)) {
        toast.dismiss(NO_CURSOR);
        return setDone(`${label}: entrou no contrato.`);
      }
      setDone('');
      toast.warning('Clique no contrato, no ponto onde a variável deve entrar, e tente de novo.', { id: NO_CURSOR });
    } else if (await copyTextToClipboard(snippet)) setDone(`${label}: copiado. Agora cole no Word.`);
    else toast.info(`Não copiou sozinho. Escreva no Word: ${snippet}`);
  }

  return (
    <aside className="contract-variables" aria-labelledby={`${id}-title`}>
      <div className="contract-variables-head">
        <h2 id={`${id}-title`}>Variáveis</h2>
        <label className="contract-variables-search">
          <Search aria-hidden="true" />
          <input
            ref={search} type="search" value={query} placeholder="Buscar variável" aria-label="Buscar variável" autoComplete="off" spellCheck={false}
            onChange={(event) => setQuery(event.target.value)} onKeyDown={(event) => { if (event.key === 'Escape') setQuery(''); }}
          />
        </label>
        <div className="contract-variables-note">
          {!done && <p>{inserting ? 'Clique no ponto certo do contrato e depois na variável.' : 'Clique para copiar o código e cole no seu arquivo do Word.'}</p>}
          <p role="status">{done}</p>
        </div>
        <p role="status" className="sr-only">{searching ? (found === 1 ? '1 variável encontrada' : `${found} variáveis encontradas`) : ''}</p>
      </div>

      <div className="contract-variables-list">
        {groups.map((group) => (
          <Group key={group.id} id={`${id}-${group.id}`} group={group} open={searching || open.includes(group.id)} onToggle={searching ? undefined : () => toggle(group.id)}>
            {group.variables.map((variable) => (
              <li key={variable.key}>
                <VariableButton variable={variable} inserting={inserting} used={used.has(variable.key)} disabled={inserting && !api} onUse={() => void use(variable)} />
              </li>
            ))}
          </Group>
        ))}
        {found === 0 && (
          <div className="contract-variables-empty">
            <strong>Nenhuma variável com “{query.trim()}”</strong>
            <p>Tente uma palavra mais curta, como “valor”, “data” ou “endereço”.</p>
            <Button type="button" variant="outline" size="sm" className="pointer-coarse:h-11" onClick={() => { setQuery(''); search.current?.focus(); }}>Ver todas</Button>
          </div>
        )}
      </div>
      <p className="contract-variables-foot">Se faltar um dado, o contrato só é gerado depois de completar. O que é <em>opcional</em> sai em branco.</p>
    </aside>
  );
}

/** Na busca (`onToggle` ausente) o grupo fica aberto e o título não é botão: não há o que fechar. */
function Group({ id, group, open, onToggle, children }: { id: string; group: ContractVariableGroup; open: boolean; onToggle?: () => void; children: ReactNode }) {
  const Icon = ICONS[group.id], count = group.variables.length;
  const title = <><Icon aria-hidden="true" /><span>{group.label}</span> <small>{count}<span className="sr-only">{count === 1 ? ' variável' : ' variáveis'}</span></small></>;
  return (
    <section className="contract-variable-group">
      <h3 id={id}>{onToggle ? <button type="button" aria-expanded={open} aria-controls={`${id}-list`} onClick={onToggle}>{title}<ChevronDown aria-hidden="true" /></button> : <span>{title}</span>}</h3>
      <ul id={`${id}-list`} aria-labelledby={id} hidden={!open}>{children}</ul>
    </section>
  );
}

function VariableButton({ variable: { label, example, whenEmpty }, inserting, used, disabled, onUse }: { variable: ContractVariable; inserting: boolean; used: boolean; disabled: boolean; onUse: () => void }) {
  const id = useId(), Action = inserting ? Plus : Copy;
  return (
    <button
      type="button" disabled={disabled} aria-labelledby={`${id}-label`} aria-describedby={used ? `${id}-example ${id}-used` : `${id}-example`}
      // Não tira o foco nem a seleção do documento: a inserção vai para o cursor atual.
      onMouseDown={inserting ? (event) => event.preventDefault() : undefined}
      onClick={onUse}
    >
      <span className="contract-variable-text">
        <span id={`${id}-label`}>{label}{whenEmpty === 'blank' && <> <em>opcional</em></>}</span>
        <small id={`${id}-example`} title={example}><span className="sr-only">Exemplo:</span> {example}</small>
      </span>
      <span className="contract-variable-mark" data-used={used || undefined}>
        {used && <><Check aria-hidden="true" /><span id={`${id}-used`} className="sr-only">Já está no contrato</span></>}
        <Action aria-hidden="true" />
      </span>
    </button>
  );
}

const OPEN_KEY = 'clinicare:contract-variable-groups';
/** Grupos abertos, lembrados até fechar a aba. Começa com o do paciente, o mais usado; com o painel embaixo do editor, todos fechados. */
function useOpenGroups(): [GroupId[], (id: GroupId) => void] {
  const [open, setOpen] = useState<GroupId[]>(() => {
    try {
      const stored: unknown = JSON.parse(sessionStorage.getItem(OPEN_KEY) ?? 'null');
      if (Array.isArray(stored)) return CONTRACT_VARIABLE_GROUPS.map(({ id }) => id).filter((id) => stored.includes(id));
    } catch { /* armazenamento bloqueado: vale o padrão */ }
    return window.matchMedia?.('(max-width: 1100px)').matches ? [] : ['paciente'];
  });
  return [open, (id) => {
    const next = open.includes(id) ? open.filter((other) => other !== id) : [...open, id];
    setOpen(next);
    try { sessionStorage.setItem(OPEN_KEY, JSON.stringify(next)); } catch { /* só não lembra */ }
  }];
}

const NONE: ReadonlySet<string> = new Set();
/** O que o documento aberto já usa, relido quando a pessoa para de escrever. */
function useUsedVariables(api: ContractDocxEditorApi | null): ReadonlySet<string> {
  const [read, setRead] = useState<{ api: ContractDocxEditorApi; used: ReadonlySet<string> } | null>(null);
  useEffect(() => {
    if (!api) return;
    let timer: number | undefined;
    const update = () => setRead({ api, used: usedVariables(api.text()) });
    update();
    const stop = api.onChange(() => {
      window.clearTimeout(timer);
      timer = window.setTimeout(update, 400);
    });
    return () => { stop(); window.clearTimeout(timer); };
  }, [api]);
  return read && read.api === api ? read.used : NONE;
}
