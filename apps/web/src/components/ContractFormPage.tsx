import { useMutation, useQuery } from '@tanstack/react-query';
import { Link, useBlocker } from '@tanstack/react-router';
import { ArrowLeft, Check, Download, FileUp, RotateCw, Save, Upload } from 'lucide-react';
import { Component, lazy, Suspense, useCallback, useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { toast } from 'sonner';
import type { ContractDocxEditorApi } from '@/components/contract-editor/ContractDocxEditor';
import { readDocxTemplateXml } from '@/components/contract-editor/docx-text';
import { CONTRACT_VARIABLES, checkTemplateVariables, enableVariable, extractTemplateVariables, variableSnippet } from '@/components/contract-editor/variables';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { ApiError } from '@/lib/api';
import { useEntitlements } from '@/lib/entitlements';
import { combosQuery, contractDraftDocxQuery, contractPlaceholdersQuery, fetchContractDraftUrl, proceduresQuery, usePresignContractVersionPdf, usePublishContractDraft, useSaveContractDraft, useSaveContractDraftConfiguration } from '@/lib/queries';
import type { Contract } from '@/lib/schemas';
import { sha256Hex } from '@/lib/sha256';

// Editor DOCX pesado (Eigenpal): chunk separado, só baixado por quem tem `contracts.editor`.
const ContractDocxEditor = lazy(() => import('@/components/contract-editor/ContractDocxEditor'));
const DOCX_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const DISCARD_EDITOR_CHANGES = 'Importar outro arquivo descarta as alterações não salvas no editor. Continuar?';
const LEAVE_EDITOR_CHANGES = 'Há alterações não salvas no editor. Sair mesmo assim?';
const variableLabel = (key: string) => CONTRACT_VARIABLES.find((variable) => variable.key === key)?.label ?? key;

export type ContractMetadata = { title: string; kind: Contract['kind']; procedureId: string | null; comboId: string | null; active?: boolean };

type Props = {
  heading: string;
  submitLabel: string;
  initial?: Partial<ContractMetadata>;
  notice?: ReactNode;
  actions?: ReactNode;
  saving?: boolean;
  onSave: (data: ContractMetadata) => Promise<unknown>;
  contract?: Contract;
};

const CONTEXTS = ['patient', 'professional', 'clinic', 'application', 'plan'] as const;
const contextLabel = (key: string) => ({ patient: 'Paciente', professional: 'Profissional', clinic: 'Clínica', application: 'Aplicação', plan: 'Plano' })[key] ?? key;
const contextDescription = (key: string) => ({
  patient: 'Nome, CPF e data de nascimento',
  professional: 'Nome e registro profissional',
  clinic: 'Nome da clínica',
  application: 'Data de aplicação do contrato',
  plan: 'Procedimentos incluídos no plano',
})[key] ?? '';

// Cadastro/edição de contrato no modelo DOCX (ADR-0005): metadados no topo,
// draft DOCX + placeholders + publish gerando versões imutáveis.
export function ContractFormPage({ heading, submitLabel, initial = {}, notice, actions, saving, onSave, contract }: Props) {
  const [title, setTitle] = useState(initial.title ?? '');
  const [kind, setKind] = useState<Contract['kind']>(initial.kind ?? 'standard');
  const [procedureId, setProcedureId] = useState(initial.procedureId ?? '');
  const [comboId, setComboId] = useState(initial.comboId ?? '');
  const procedures = useQuery(proceduresQuery).data ?? [];
  const combos = useQuery(combosQuery).data ?? [];

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    try {
      if (title.trim().length < 2) throw new Error('Informe o nome do contrato.');
      if (kind === 'procedure' && !procedureId) throw new Error('Escolha o procedimento deste contrato.');
      if (kind === 'combo' && !comboId) throw new Error('Escolha o combo deste contrato.');
      await onSave({ title: title.trim(), kind, procedureId: kind === 'procedure' ? procedureId : null, comboId: kind === 'combo' ? comboId : null });
    } catch (error) {
      if (!(error instanceof ApiError)) toast.error((error as Error).message);
    }
  }

  return (
    <form className={`contract-form-page grid gap-4${contract ? '' : ' contract-creation-form'}`} onSubmit={submit} noValidate>
      <section className={`panel contract-settings-panel grid gap-4${contract ? '' : ' contract-creation-panel'}`}>
        <div className="panel-header form-page-header">
          <div>
            <Link to="/contratos" className="text-button mb-2"><ArrowLeft size={14} /> Contratos</Link>
            <h2>{heading}</h2>
          </div>
          <div className="form-page-actions">
            {actions && <div className="form-page-extra-actions">{actions}</div>}
            <Button type="button" variant="outline" asChild><Link to="/contratos">Cancelar</Link></Button>
            <Button type="submit" disabled={saving}>{submitLabel}</Button>
          </div>
        </div>
        {notice && <div className="contract-notice">{notice}</div>}
        {!contract && <div className="contract-create-intro">
          <span className="contract-create-kicker">MODELO DE CONTRATO</span>
          <h3>Organize seu modelo DOCX</h3>
          <p>Salve o nome e recupere seu arquivo DOCX no Free. No Standard, você também configura os campos, publica versões e gera contratos para pacientes.</p>
        </div>}
        <div className="contract-create-layout">
        <div className="contract-metadata-grid grid max-w-3xl gap-4">
          <Label className="flex-col items-stretch gap-1.5">
            Nome do contrato
            <Input value={title} onChange={(event) => setTitle(event.target.value)} required autoFocus={!initial.title} placeholder="Ex.: Termo de prestação de serviços" />
          </Label>
          <div className="contract-kind-field" role="group" aria-labelledby="contract-kind-label">
            <span id="contract-kind-label" className="contract-kind-label">Onde este contrato será usado?</span>
            <div className="contract-kind-options">
              {([
                ['standard', 'Padrão', 'Em todos os acompanhamentos'],
                ['procedure', 'Procedimento', 'Quando um procedimento for contratado'],
                ['combo', 'Combo', 'Quando um combo for contratado'],
              ] as const).map(([value, label, description]) => (
                <label key={value} className={`contract-kind-option${kind === value ? ' is-selected' : ''}`}>
                  <input type="radio" name="contract-kind" value={value} checked={kind === value} onChange={() => setKind(value)} />
                  <span className="contract-kind-radio" aria-hidden="true" />
                  <span><strong>{label}</strong><small>{description}</small></span>
                </label>
              ))}
            </div>
          </div>
          {kind === 'procedure' && (
            <Label className="flex-col items-stretch gap-1.5">
              Procedimento
              <NativeSelect value={procedureId} onChange={(event) => setProcedureId(event.target.value)}>
                <NativeSelectOption value="">Selecione…</NativeSelectOption>
                {procedures.map((procedure) => <NativeSelectOption key={procedure.id} value={procedure.id}>{procedure.name}</NativeSelectOption>)}
              </NativeSelect>
            </Label>
          )}
          {kind === 'combo' && (
            <Label className="flex-col items-stretch gap-1.5">
              Combo
              <NativeSelect value={comboId} onChange={(event) => setComboId(event.target.value)}>
                <NativeSelectOption value="">Selecione…</NativeSelectOption>
                {combos.map((combo) => <NativeSelectOption key={combo.id} value={combo.id}>{combo.name}</NativeSelectOption>)}
              </NativeSelect>
            </Label>
          )}
        </div>
        {!contract && <aside className="contract-next-step" aria-label="Próximas etapas">
          <span className="contract-next-step-kicker">DEPOIS DE SALVAR</span>
          <div className="contract-next-item is-current"><span>1</span><div><strong>Dados básicos</strong><small>Nome e aplicação do contrato</small></div></div>
          <div className="contract-next-connector" />
          <div className="contract-next-item"><span>2</span><div><strong>Modelo DOCX</strong><small>Envie o arquivo e configure os campos</small></div></div>
          <div className="contract-next-connector" />
          <div className="contract-next-item"><span>3</span><div><strong>Publicação</strong><small>Revise e libere para assinatura</small></div></div>
        </aside>}
        </div>
      </section>
      {contract && <ContractDraftPanel contract={contract} />}
    </form>
  );
}

function ContractDraftPanel({ contract }: { contract: Contract }) {
  const placeholders = useQuery(contractPlaceholdersQuery).data ?? [];
  const entitlements = useEntitlements();
  const canGenerate = entitlements.has('contracts.generation');
  const canEdit = entitlements.has('contracts.editor');
  const entitlementsKnown = !entitlements.isPending && !entitlements.isError;
  const [file, setFile] = useState<File | null>(null);
  const [contexts, setContexts] = useState<Record<string, { enabled: boolean; required: boolean }>>(() =>
    Object.fromEntries(CONTEXTS.map((key) => [key, { ...(contract.draftContextConfiguration?.[key] ?? { enabled: false, required: false }) }])) as Record<string, { enabled: boolean; required: boolean }>,
  );
  const [allowed, setAllowed] = useState<string[]>(contract.draftAllowedPlaceholders ?? []);
  const [required, setRequired] = useState<string[]>(contract.draftRequiredPlaceholders ?? []);
  const [pdfFile, setPdfFile] = useState<File | null>(null);
  const saveDraft = useSaveContractDraft();
  const saveConfiguration = useSaveContractDraftConfiguration();
  const publish = usePublishContractDraft();
  const attachPdf = usePresignContractVersionPdf();
  const downloadDraft = useMutation({
    mutationFn: () => fetchContractDraftUrl(contract.id),
    onSuccess: (url) => window.location.assign(url),
    onError: (error) => toast.error(error instanceof Error ? error.message : 'Não foi possível recuperar o DOCX.'),
  });
  const current = contract.versions.at(-1);
  // Editor visual montado (ou null): consultado na hora de importar e ao sair da página.
  const editorRef = useRef<ContractDocxEditorApi | null>(null);

  // Aviso do navegador ao recarregar ou fechar a aba com edições não salvas no editor.
  useEffect(() => {
    if (!canEdit) return;
    const handler = (event: BeforeUnloadEvent) => {
      if (editorRef.current?.hasUnsavedChanges()) event.preventDefault();
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [canEdit]);

  // Navegação dentro do app (links, voltar/avançar) com edições não salvas: confirma antes de sair. O aviso
  // de recarregar/fechar a aba é só o `beforeunload` acima (`enableBeforeUnload: false`), sem aviso em dobro.
  // Mudar só a busca ou o hash mantém esta página e o editor montados, então não pergunta.
  const confirmLeave = useCallback(({ current, next }: { current: { pathname: string }; next: { pathname: string } }) => {
    if (current.pathname === next.pathname || !editorRef.current?.hasUnsavedChanges()) return false;
    return !window.confirm(LEAVE_EDITOR_CHANGES);
  }, []);
  useBlocker({ shouldBlockFn: confirmLeave, enableBeforeUnload: false, disabled: !canEdit });

  function importDocx() {
    if (!file) return;
    // Salvar um DOCX importado reabre o editor com ele: confirma antes de descartar as edições.
    if (editorRef.current?.hasUnsavedChanges() && !window.confirm(DISCARD_EDITOR_CHANGES)) return;
    saveDraft.mutate({ id: contract.id, file, contexts, allowedPlaceholders: allowed, requiredPlaceholders: required });
  }

  const toggle = (list: string[], value: string) => (list.includes(value) ? list.filter((item) => item !== value) : [...list, value]);
  const markVariable = (key: string) => {
    const next = enableVariable({ contexts, allowed }, key);
    setContexts(next.contexts);
    setAllowed(next.allowed);
  };

  // Salva o DOCX do editor habilitando antes as variáveis conhecidas que foram digitadas à mão no documento.
  // A configuração muda já, porque o pedido precisa dela; o aviso só sai quando a API aceita o rascunho.
  function saveFromEditor(file: File, typedVariables: string[], callbacks: { onError: () => void }) {
    const next = typedVariables.reduce(enableVariable, { contexts, allowed });
    if (typedVariables.length) {
      setContexts(next.contexts);
      setAllowed(next.allowed);
    }
    saveDraft.mutate(
      { id: contract.id, file, contexts: next.contexts, allowedPlaceholders: next.allowed, requiredPlaceholders: required },
      {
        onSuccess: () => {
          editorRef.current?.markSaved();
          if (typedVariables.length) toast.info(`${typedVariables.length === 1 ? 'Variável habilitada' : 'Variáveis habilitadas'} neste contrato: ${typedVariables.map((key) => `${variableLabel(key)} {${key}}`).join(', ')}.`);
        },
        onError: callbacks.onError,
      },
    );
  }

  return (
    <>
    {canEdit && (
      <ContractVisualEditor
        contract={contract}
        allowed={allowed}
        saving={saveDraft.isPending}
        canSave={!canGenerate || placeholders.length > 0}
        checkVariables={canGenerate}
        onVariableInserted={markVariable}
        editorRef={editorRef}
        onSave={saveFromEditor}
      />
    )}
    <div className="grid items-start gap-4 lg:grid-cols-2">
      <section className="panel contract-content-panel grid gap-3">
        <h3 className="m-0 text-base font-semibold">Draft DOCX</h3>
        <p className="m-0 text-sm text-muted-foreground">
          {contract.draftDocxHash ? `Draft salvo · hash ${contract.draftDocxHash.slice(0, 12)}… · ${contract.draftDocxSize ?? '?'} bytes.` : 'Nenhum draft enviado. Envie o .docx do modelo.'}
        </p>
        {entitlementsKnown && !canEdit && (
          <p role="note" className="m-0 rounded-lg border border-border bg-muted p-3 text-sm">
            Com o Standard ou o Pró, você edita o DOCX direto no navegador e insere os campos com um clique.{' '}
            <Link className="underline" to="/planos-saas">Conheça os planos</Link>
          </p>
        )}
        {contract.draftDocxHash && <Button type="button" variant="outline" disabled={downloadDraft.isPending} onClick={() => downloadDraft.mutate()}>
          {downloadDraft.isPending ? 'Preparando download…' : 'Baixar DOCX'}
        </Button>}
        <Label className="flex-col items-stretch gap-1.5">
          Arquivo .docx
          <Input type="file" accept=".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document" onChange={(event) => setFile(event.target.files?.[0] ?? null)} />
        </Label>
        {canGenerate ? <><fieldset className="contract-fieldset">
          <legend>Dados usados no documento</legend>
          <p>Escolha quais informações podem preencher os campos entre chaves no DOCX.</p>
          <div className="contract-context-grid">
            {CONTEXTS.map((key) => (
              <label key={key} className={`contract-context-card${contexts[key]?.enabled ? ' is-enabled' : ''}`}>
                <input type="checkbox" checked={contexts[key]?.enabled ?? false} onChange={(event) => setContexts((prev) => ({ ...prev, [key]: { enabled: event.target.checked, required: event.target.checked ? prev[key]?.required ?? false : false } }))} />
                <span className="contract-context-copy"><strong>{contextLabel(key)}</strong><small>{contextDescription(key)}</small></span>
                <span className="contract-context-required">
                  <input type="checkbox" disabled={!contexts[key]?.enabled} checked={contexts[key]?.required ?? false} onChange={(event) => setContexts((prev) => ({ ...prev, [key]: { enabled: prev[key]?.enabled ?? false, required: event.target.checked } }))} />
                  <small>Obrigatório</small>
                </span>
              </label>
            ))}
          </div>
        </fieldset>
        <fieldset className="contract-fieldset">
          <legend>Campos do documento</legend>
          <p>Permita apenas os campos que realmente aparecem no arquivo. Marque como obrigatório quando não puder ficar vazio.</p>
          {placeholders.length ? (
            <div className="contract-placeholder-list">
              {placeholders.map((placeholder) => {
                const enabled = allowed.includes(placeholder);
                return (
                  <div key={placeholder} className={`contract-placeholder-row${enabled ? ' is-enabled' : ''}`}>
                    <label className="contract-placeholder-main">
                      <input type="checkbox" checked={enabled} onChange={() => { setAllowed((prev) => toggle(prev, placeholder)); if (enabled) setRequired((prev) => prev.filter((item) => item !== placeholder)); }} />
                      <code>{`{${placeholder}}`}</code>
                    </label>
                    <label className="contract-required-toggle"><input type="checkbox" aria-label={`${placeholder} obrigatório`} disabled={!enabled} checked={required.includes(placeholder)} onChange={() => setRequired((prev) => toggle(prev, placeholder))} /> Obrigatório</label>
                  </div>
                );
              })}
            </div>
          ) : <p className="contract-inline-empty">Carregando os campos disponíveis…</p>}
        </fieldset></> : <p className="m-0 text-sm text-muted-foreground">No Free, você pode importar e baixar seu DOCX. Configurar campos e publicar para gerar contratos exige Standard; o modelo e seu histórico ficam preservados.</p>}
        <div className="contract-workflow-actions">
          <Button type="button" disabled={!file || saveDraft.isPending || (canGenerate && !placeholders.length)} onClick={importDocx}>
            <Upload /> {saveDraft.isPending ? 'Enviando DOCX…' : 'Salvar DOCX'}
          </Button>
          {canGenerate && !file && contract.draftDocxHash && <Button type="button" variant="outline" disabled={saveConfiguration.isPending || !placeholders.length} onClick={() => saveConfiguration.mutate({ id: contract.id, contexts, allowedPlaceholders: allowed, requiredPlaceholders: required })}>
            {saveConfiguration.isPending ? 'Salvando campos…' : 'Salvar configuração'}
          </Button>}
          {canGenerate ? <Button type="button" variant="outline" disabled={!contract.draftDocxHash || publish.isPending} onClick={() => publish.mutate(contract.id)}>
            <Check /> {publish.isPending ? 'Publicando…' : `Publicar v${(contract.currentVersion ?? 0) + 1}`}
          </Button> : <span className="text-sm text-muted-foreground">Publicação e geração disponíveis no Standard.</span>}
        </div>
      </section>
      <section className="panel contract-preview-panel grid gap-3" aria-label="Versões publicadas">
        <h3 className="m-0 text-base font-semibold">Versões publicadas</h3>
        {current ? (
          <p className="m-0 text-sm text-muted-foreground">
            Atual v{current.version} · {current.hasSourceDocx ? 'fonte DOCX congelada' : 'sem DOCX'} · {current.hasRenderedPdf ? 'PDF anexado' : 'sem PDF'} · {(current.allowedPlaceholders ?? []).length} placeholders permitidos.
          </p>
        ) : (
          <p className="m-0 text-sm text-muted-foreground">Nenhuma versão publicada. O publish cria a v1 imutável usada na materialização do acompanhamento.</p>
        )}
        <div className="grid gap-2">
          {contract.versions.map((version) => (
            <div key={version.version} className="rounded-md border p-3 text-sm">
              <strong>v{version.version}</strong> · {version.hasSourceDocx ? 'DOCX' : 'sem DOCX'} · {version.hasRenderedPdf ? 'PDF' : 'sem PDF'}
              {(version.requiredPlaceholders ?? []).length > 0 && <span> · obrigatórios: {(version.requiredPlaceholders ?? []).join(', ')}</span>}
            </div>
          ))}
        </div>
        {canGenerate && current && !current.hasRenderedPdf && (
          <div className="grid gap-2">
            <Label className="flex-col items-stretch gap-1.5">
              PDF da versão atual (opcional)
              <Input type="file" accept="application/pdf" onChange={(event) => setPdfFile(event.target.files?.[0] ?? null)} />
            </Label>
            <Button type="button" variant="outline" disabled={!pdfFile || attachPdf.isPending} onClick={() => pdfFile && attachPdf.mutate({ id: contract.id, file: pdfFile })}>
              <FileUp /> Anexar PDF
            </Button>
          </div>
        )}
      </section>
    </div>
    </>
  );
}

type VisualEditorProps = {
  contract: Contract;
  allowed: string[];
  saving: boolean;
  canSave: boolean;
  /**
   * Confere as variáveis digitadas antes de salvar. Só com `contracts.generation`: sem ele a API não valida
   * as variáveis nem guarda a configuração, então não há o que bloquear nem habilitar.
   */
  checkVariables: boolean;
  onVariableInserted: (key: string) => void;
  /** `typedVariables`: variáveis conhecidas que o documento usa e ainda não estão permitidas. */
  onSave: (file: File, typedVariables: string[], callbacks: { onError: () => void }) => void;
  /** Recebe o editor montado (ou null) para o painel consultar alterações não salvas. */
  editorRef: RefObject<ContractDocxEditorApi | null>;
};

/** `bytes`: o DOCX que o editor gerou e o navegador não leu, guardado para o usuário baixá-lo. */
type SaveBlock = { kind: 'unknown'; tags: string[] } | { kind: 'unreadable'; bytes: ArrayBuffer };
const BLOCK_SUMMARY_CLASS = 'm-0 rounded-sm font-medium text-destructive outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50';

// Editor DOCX no navegador + painel "Variáveis". Salvar serializa o documento e reutiliza o upload do draft.
function ContractVisualEditor({ contract, allowed, saving, canSave, checkVariables, onVariableInserted, onSave, editorRef }: VisualEditorProps) {
  const [editorApi, setEditorApi] = useState<ContractDocxEditorApi | null>(null);
  useEffect(() => {
    editorRef.current = editorApi;
    return () => { editorRef.current = null; };
  }, [editorApi, editorRef]);
  const [serializing, setSerializing] = useState(false);
  // Salvamento bloqueado antes do envio: tags digitadas que não são variáveis do sistema, ou DOCX do editor
  // que o navegador não conseguiu ler para conferi-las.
  const [blocked, setBlocked] = useState<SaveBlock | null>(null);
  const blockSummaryId = useId();
  const blockSummaryRef = useRef<HTMLParagraphElement>(null);
  // Leva o foco ao aviso a cada salvamento bloqueado (cada bloqueio é um objeto novo).
  useEffect(() => {
    if (blocked) blockSummaryRef.current?.focus();
  }, [blocked]);
  // `sourceHash` é o draft que abriu o editor e `shownHash`, o DOCX que ele exibe agora (o aberto ou o último
  // salvo por ele). `pendingHash` é o salvamento em andamento. Se o draft do servidor for o exibido ou o pendente,
  // o editor não recarrega (mantém cursor e histórico); qualquer outro hash (DOCX importado, inclusive o mesmo
  // arquivo de antes) reabre o documento.
  const [sourceHash, setSourceHash] = useState<string | null>(contract.draftDocxHash ?? null);
  const [shownHash, setShownHash] = useState<string | null>(contract.draftDocxHash ?? null);
  const [pendingHash, setPendingHash] = useState<string | null>(null);
  // Força remontar o editor mesmo quando o draft volta a um hash já aberto antes.
  const [generation, setGeneration] = useState(0);
  const latestHash = contract.draftDocxHash ?? null;
  if (pendingHash !== null && latestHash === pendingHash) {
    // O servidor confirmou o salvamento deste editor: ele passa a ser o exibido, sem recarregar.
    setShownHash(pendingHash);
    setPendingHash(null);
  } else if (latestHash !== shownHash && latestHash !== pendingHash) {
    setSourceHash(latestHash);
    setShownHash(latestHash);
    setGeneration((value) => value + 1);
    setEditorApi(null);
    // Outro documento aberto: o aviso de bloqueio do anterior não vale mais.
    setBlocked(null);
  }
  const source = useQuery(contractDraftDocxQuery(contract.id, sourceHash));
  const ready = editorApi !== null && source.isSuccess;
  const docxFileName = `${contract.title.trim() || 'contrato'}.docx`;

  function insert(key: string) {
    if (!editorApi?.insert(variableSnippet(key))) {
      toast.warning('Clique no documento, no ponto onde a variável deve entrar, e tente de novo.');
      return;
    }
    onVariableInserted(key);
  }

  async function save() {
    if (!editorApi) return;
    setSerializing(true);
    setBlocked(null);
    try {
      const bytes = await editorApi.save();
      if (!bytes) throw new Error('O editor ainda está abrindo o documento. Tente de novo em instantes.');
      // Variáveis digitadas à mão: lidas das mesmas partes do DOCX que a API valida. Sem `checkVariables`
      // nada é lido e a API valida o arquivo; com ele, um DOCX que o navegador não lê não é enviado.
      let toEnable: string[] = [];
      if (checkVariables) {
        const xml = await readDocxTemplateXml(bytes);
        if (xml === null) {
          setBlocked({ kind: 'unreadable', bytes });
          return;
        }
        const typed = checkTemplateVariables(extractTemplateVariables(xml), allowed);
        if (typed.unknown.length) {
          setBlocked({ kind: 'unknown', tags: typed.unknown });
          return;
        }
        toEnable = typed.toEnable;
      }
      const file = new File([bytes], docxFileName, { type: DOCX_TYPE });
      const hash = await sha256Hex(file);
      setPendingHash(hash);
      onSave(file, toEnable, { onError: () => setPendingHash(null) });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Não foi possível gerar o DOCX do editor.');
    } finally {
      setSerializing(false);
    }
  }

  // Baixa os bytes exatos que o editor acabou de gerar, para importá-los de volta pelo campo Arquivo .docx.
  function downloadEditorDocx(bytes: ArrayBuffer) {
    const url = URL.createObjectURL(new Blob([bytes], { type: DOCX_TYPE }));
    const link = document.createElement('a');
    link.href = url;
    link.download = docxFileName;
    document.body.append(link);
    link.click();
    link.remove();
    // Libera o object URL depois que o navegador já iniciou o download.
    window.setTimeout(() => URL.revokeObjectURL(url), 0);
  }

  // O editor fica dentro do formulário de metadados: Enter num campo da barra do editor não pode submetê-lo.
  const blockImplicitSubmit = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Enter' && event.target instanceof HTMLInputElement) event.preventDefault();
  };

  return (
    <section className="panel contract-editor-panel" aria-labelledby="contract-editor-title">
      <div className="contract-editor-header">
        <div className="grid gap-1">
          <h3 id="contract-editor-title" className="m-0 text-base font-semibold">Editor visual</h3>
          <p className="m-0 text-sm text-muted-foreground">Edite o modelo aqui mesmo. Clique no documento e escolha uma variável para inseri-la no cursor.</p>
        </div>
        <Button type="button" disabled={!ready || !canSave || saving || serializing} onClick={() => void save()}>
          <Save /> {saving || serializing ? 'Salvando rascunho…' : 'Salvar rascunho'}
        </Button>
      </div>
      {blocked?.kind === 'unreadable' && (
        <div role="group" aria-labelledby={blockSummaryId} className="grid justify-items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm">
          <p id={blockSummaryId} ref={blockSummaryRef} role="alert" tabIndex={-1} className={BLOCK_SUMMARY_CLASS}>
            Não foi possível verificar o documento gerado pelo editor. Tente salvar de novo; se persistir, baixe a versão do editor e importe-a pelo campo Arquivo .docx.
          </p>
          <Button type="button" variant="outline" size="sm" onClick={() => downloadEditorDocx(blocked.bytes)}>
            <Download aria-hidden="true" /> Baixar versão do editor
          </Button>
        </div>
      )}
      {blocked?.kind === 'unknown' && (
        <div role="group" aria-labelledby={blockSummaryId} className="grid gap-2 rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm">
          <p id={blockSummaryId} ref={blockSummaryRef} role="alert" tabIndex={-1} className={BLOCK_SUMMARY_CLASS}>
            Rascunho não salvo: {blocked.tags.length === 1 ? 'esta variável não existe' : 'estas variáveis não existem'} no sistema.
          </p>
          <ul role="list" className="m-0 flex flex-wrap gap-1.5 p-0" aria-label="Variáveis inválidas">
            {blocked.tags.map((tag) => <li key={tag} className="list-none"><code className="inline-block max-w-full rounded border border-destructive/30 bg-background px-1.5 py-0.5 text-xs [overflow-wrap:anywhere]">{`{${tag}}`}</code></li>)}
          </ul>
          <p className="m-0 text-muted-foreground">
            Corrija ou apague no documento e salve de novo. Use uma das variáveis válidas, de preferência pelo painel Variáveis:
          </p>
          <ul role="list" className="m-0 flex flex-wrap gap-1.5 p-0" aria-label="Variáveis válidas">
            {CONTRACT_VARIABLES.map((variable) => <li key={variable.key} className="list-none"><code className="rounded border border-border bg-background px-1.5 py-0.5 text-xs text-[var(--deep)]">{`{${variable.key}}`}</code></li>)}
          </ul>
        </div>
      )}
      <div className="contract-editor-layout">
        <div className="contract-editor-frame" onKeyDown={blockImplicitSubmit}>
          {source.isError ? (
            <div role="alert" className="contract-editor-message">
              <p className="m-0">{source.error.message}</p>
              <p className="m-0 text-muted-foreground">Você ainda pode baixar ou importar o DOCX logo abaixo.</p>
              <Button type="button" variant="outline" onClick={() => void source.refetch()}><RotateCw /> Tentar de novo</Button>
            </div>
          ) : source.isPending ? (
            <p role="status" className="contract-editor-message">Abrindo o DOCX…</p>
          ) : (
            <EditorBoundary>
              <Suspense fallback={<p role="status" className="contract-editor-message">Carregando o editor…</p>}>
                <ContractDocxEditor key={`${sourceHash ?? 'blank'}:${generation}`} source={source.data} onReady={(api) => setEditorApi(api)} />
              </Suspense>
            </EditorBoundary>
          )}
        </div>
        <aside className="contract-variables" aria-labelledby="contract-variables-title">
          <h4 id="contract-variables-title">Variáveis</h4>
          <p>Clique no documento e depois na variável. Ela entra no cursor e passa a ser permitida neste contrato.</p>
          {CONTEXTS.map((context) => (
            <div key={context} role="group" aria-labelledby={`contract-variables-${context}`} className="contract-variable-group">
              <span id={`contract-variables-${context}`} className="contract-variable-group-label">{contextLabel(context)}</span>
              {CONTRACT_VARIABLES.filter((variable) => variable.context === context).map((variable) => {
                const isAllowed = allowed.includes(variable.key);
                return (
                  <Button
                    key={variable.key}
                    type="button"
                    variant="outline"
                    size="sm"
                    className={`contract-variable-button grid h-auto min-h-9 w-full grid-cols-[minmax(0,1fr)_auto] justify-items-start gap-x-2 gap-y-0.5 px-2.5 py-1.5 text-left whitespace-normal${isAllowed ? ' is-allowed' : ''}`}
                    disabled={!ready}
                    // Não tira o foco nem a seleção do documento: a inserção vai para o cursor atual.
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => insert(variable.key)}
                  >
                    <span className="contract-variable-label">{variable.label}{isAllowed && <span className="sr-only">, já permitida</span>}</span>
                    <code aria-hidden="true">{`{${variable.key}}`}</code>
                    {isAllowed && <Check aria-hidden="true" />}
                  </Button>
                );
              })}
            </div>
          ))}
        </aside>
      </div>
    </section>
  );
}

// Falha ao baixar o chunk do editor (rede, deploy novo) não derruba a tela do contrato.
class EditorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div role="alert" className="contract-editor-message">
        <p className="m-0">Não foi possível carregar o editor visual.</p>
        <Button type="button" variant="outline" onClick={() => window.location.reload()}><RotateCw /> Recarregar página</Button>
      </div>
    );
  }
}
