import './contracts.css';
import { useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { ArrowLeft } from 'lucide-react';
import { useRef, useState, type FormEvent } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { useEntitlements } from '@/lib/entitlements';
import { suggestedTitle } from '@/lib/patient-attachments';
import { saveContractDraft, useCreateContract } from '@/lib/queries';
import { ContractDetailsFields, useContractDetails } from './ContractDetailsFields';
import { DOCX_ACCEPT } from './contract';
import { FilePicker } from './FilePicker';
import { useDocxFile } from './useDocxFile';

export type ImportFailure = { fileName: string; reason: string };
declare module '@tanstack/react-router' {
  interface HistoryState {
    /** O contrato foi criado, mas o arquivo escolhido não entrou: a tela dele explica e oferece tentar de novo. */
    contractImportFailure?: ImportFailure;
  }
}

/** Nome, onde é usado e, se houver, o arquivo pronto. Termina sempre no editor do contrato criado. */
export function NewContractForm() {
  const navigate = useNavigate(), client = useQueryClient();
  const { has } = useEntitlements();
  const create = useCreateContract();
  const details = useContractDetails();
  const docx = useDocxFile();
  const [step, setStep] = useState<'creating' | 'sending' | null>(null);
  // Trava do segundo clique, que chega antes de o botão ser desabilitado: nunca dois contratos.
  const running = useRef(false);

  async function choose(file: File) {
    if (await docx.choose(file) && !details.values.title.trim()) details.change({ title: suggestedTitle(file.name) });
  }
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (running.current) return;
    const body = details.validate();
    if (!body) return;
    running.current = true;
    setStep('creating');
    try {
      const { id } = await create.mutateAsync(body);
      // Um arquivo recusado na escolha não impede a criação: a tela do contrato explica o que ficou de fora.
      let contractImportFailure: ImportFailure | undefined = docx.rejected && docx.error ? { fileName: docx.rejected, reason: docx.error } : undefined;
      if (docx.file) {
        setStep('sending');
        try {
          await saveContractDraft(client, { id, file: docx.file });
        } catch (error) {
          contractImportFailure = { fileName: docx.file.name, reason: error instanceof Error ? error.message : '' };
        }
      }
      if (!contractImportFailure) toast.success('Contrato criado.');
      await navigate({ to: '/contratos/$contractId', params: { contractId: id }, state: { contractImportFailure } });
    } catch {
      // O contrato não foi criado, e o hook já explicou: o formulário continua preenchido.
      running.current = false;
      setStep(null);
    }
  }

  return (
    <div className="contract-new">
      <Link to="/contratos" className="text-button contract-back"><ArrowLeft size={14} aria-hidden="true" /> Contratos</Link>
      <h1>Novo contrato</h1>
      <form ref={details.form} className="panel" noValidate onSubmit={(event) => { void submit(event); }}>
        <fieldset disabled={step !== null} className="contract-new-fields">
          <ContractDetailsFields details={details} autoFocus />
          {has('contracts.docx_import') && (
            <FilePicker
              label="Já tem o contrato pronto? (opcional)" accept={DOCX_ACCEPT} hint="Arquivo do Word (.docx). Sem arquivo, você começa em branco."
              file={docx.file} error={docx.error} disabled={step !== null} onChoose={(file) => void choose(file)} onRemove={docx.remove}
            />
          )}
        </fieldset>
        <div className="contract-new-actions">
          <Button type="submit" disabled={step !== null || docx.checking} className="pointer-coarse:h-11">{step === 'creating' ? 'Criando…' : step === 'sending' ? 'Enviando o arquivo…' : 'Criar contrato'}</Button>
          <Button type="button" variant="ghost" asChild className="pointer-coarse:h-11"><Link to="/contratos">Cancelar</Link></Button>
          <span role="status" className="sr-only">{step === 'creating' ? 'Criando o contrato…' : step === 'sending' ? 'Enviando o arquivo…' : ''}</span>
        </div>
      </form>
    </div>
  );
}
