import { useState } from 'react';

/** Devolve o foco a quem abriu o diálogo ou, se a ação tirou esse botão da tela, ao título da seção. */
export function useReturnFocus(headingId: string) {
  const [opener] = useState(() => document.activeElement);
  return (event: Event) => {
    if (opener?.isConnected) return;
    event.preventDefault();
    document.getElementById(headingId)?.focus();
  };
}
