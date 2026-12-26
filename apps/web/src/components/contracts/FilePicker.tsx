import { FileText, Upload } from 'lucide-react';
import { useId, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { fileSize } from '@/lib/patient-attachments';
import { cn } from '@/lib/utils';

type FilePickerProps = {
  label: string;
  accept: string;
  hint: string;
  file: File | null;
  error?: string | null;
  disabled?: boolean;
  onChoose: (file: File) => void;
  onRemove: () => void;
};

/** Área para soltar um arquivo ou escolhê-lo pelo botão. Mostra o escolhido, que pode ser trocado ou removido. */
export function FilePicker({ label, accept, hint, file, error, disabled, onChoose, onRemove }: FilePickerProps) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null), choose = useRef<HTMLButtonElement>(null);
  const [over, setOver] = useState(false);
  return (
    <div className="grid min-w-0 gap-1.5" role="group" aria-labelledby={`${id}-label`}>
      <span id={`${id}-label`} className="text-sm leading-none font-medium">{label}</span>
      <div
        className={cn('contract-drop', over && 'is-over', file && 'has-file', error && 'has-error')}
        onDragOver={(event) => { event.preventDefault(); if (!disabled) setOver(true); }}
        onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false); }}
        onDrop={(event) => { event.preventDefault(); setOver(false); const dropped = event.dataTransfer.files[0]; if (dropped && !disabled) onChoose(dropped); }}
      >
        <span className="contract-drop-icon" aria-hidden="true">{file ? <FileText /> : <Upload />}</span>
        <p id={`${id}-hint`} className="contract-drop-text" aria-live="polite">
          {file ? <><strong>{file.name}</strong><small>{fileSize(file.size)}</small></> : <><span className="pointer-coarse:hidden">Arraste o arquivo para cá ou escolha no computador.</span><span className="hidden pointer-coarse:inline">Escolha o arquivo no aparelho.</span><small>{hint}</small></>}
        </p>
        <div className="contract-drop-actions">
          <input
            ref={input} type="file" accept={accept} hidden aria-label={label} disabled={disabled}
            // Limpa para o mesmo arquivo poder ser escolhido de novo.
            onChange={(event) => { const chosen = event.target.files?.[0]; event.target.value = ''; if (chosen) onChoose(chosen); }}
          />
          <Button ref={choose} type="button" variant="outline" disabled={disabled} aria-describedby={error ? `${id}-error` : `${id}-hint`} onClick={() => input.current?.click()}>{file ? 'Trocar' : 'Escolher arquivo'}</Button>
          {file && <Button type="button" variant="ghost" className="bg-transparent" disabled={disabled} aria-label={`Remover ${file.name}`} onClick={() => { onRemove(); choose.current?.focus(); }}>Remover</Button>}
        </div>
      </div>
      {error && <p id={`${id}-error`} role="alert" className="m-0 text-sm leading-relaxed text-destructive [overflow-wrap:anywhere]">{error}</p>}
    </div>
  );
}
