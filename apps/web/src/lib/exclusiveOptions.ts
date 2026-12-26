// "Nenhum destes" numa múltipla escolha: a opção que nega as outras. Nada fica no formulário, só o texto da opção conta.

/** O texto começa com a palavra "Nenhum" ou "Nenhuma", com qualquer acento ou maiúscula. "Nenhumas" ou "Quase nenhum" não contam. */
export function isExclusiveOption(option: string): boolean {
  return /^nenhuma?(?![\p{L}\p{N}_])/u.test(option.normalize('NFD').replace(/\p{M}/gu, '').trim().toLowerCase());
}

/**
 * As respostas depois de marcar ou desmarcar uma opção, na ordem das opções, e as que saíram por causa disso. Uma resposta
 * antiga com "Nenhum destes" e outra juntas só se acerta aqui, no toque da pessoa: fica o que ela declarou ter, nunca a negação.
 */
export function toggleOption(options: readonly string[], selected: readonly unknown[], option: string, checked: boolean): { selected: string[]; cleared: string[] } {
  const wanted = options.filter((current) => current === option ? checked : selected.includes(current));
  const alone = checked && isExclusiveOption(option), denied = wanted.some((current) => !isExclusiveOption(current));
  const kept = wanted.filter((current) => alone ? current === option : !denied || !isExclusiveOption(current));
  return { selected: kept, cleared: wanted.filter((current) => !kept.includes(current)) };
}
