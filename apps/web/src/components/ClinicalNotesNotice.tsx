/** Aviso, nos formulários de paciente, para quem não recebe as observações clínicas: o campo não aparece nem é enviado. */
export function ClinicalNotesNotice({ existing = false }: { existing?: boolean }) {
  return <p role="note" className="m-0 rounded-lg border border-border bg-muted p-3 text-sm sm:col-span-2">As observações clínicas não ficam visíveis para o seu perfil. {existing ? 'O que já foi registrado continua guardado.' : 'Quem atende pode registrá-las depois.'}</p>;
}
