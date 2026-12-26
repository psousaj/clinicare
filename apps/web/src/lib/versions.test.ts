import { describe, expect, it } from 'vitest';
import type { AnamnesisHistoryEntry } from './schemas';
import { changeText } from './versions';

type Change = Pick<AnamnesisHistoryEntry, 'action' | 'changes' | 'version'>;
const change = (action: Change['action'], changes: Change['changes'] = [], version: number | null = null): Change => ({ action, changes, version });

describe('changeText', () => {
  it.each([
    [change('created', [], 1), 'criou o formulário'],
    [change('version', ['questions'], 3), 'mudou as perguntas (versão 3)'],
    [change('version', [], 3), 'mudou as perguntas (versão 3)'],
    [change('updated', ['title']), 'mudou o nome'],
    [change('updated', ['validity', 'title', 'description']), 'mudou o nome, a descrição e a validade'],
    [change('updated'), 'mudou o formulário'],
    [change('restored', ['questions'], 4), 'voltou para a versão 1, copiada como versão 4'],
    [change('restored', [], 9), 'voltou para uma versão anterior, copiada como versão 9'],
    [change('restored'), 'voltou para uma versão anterior'],
    [change('deactivated'), 'excluiu o formulário'],
    [change('reactivated'), 'reativou o formulário'],
  ])('%j', (entry, text) => {
    expect(changeText(entry, [{ version: 1 }, { version: 4, origin: 'restored', restoredFromVersion: 1 }])).toBe(text);
  });
});
