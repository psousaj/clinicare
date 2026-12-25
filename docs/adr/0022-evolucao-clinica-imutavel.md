# Evolução clínica imutável

- **Status:** Aceito.
- **Data:** 2026-12-24.

## Contexto

A 2.1 registra a evolução do paciente em texto livre, além dos problemas, alergias, medicamentos e observações ativos. É texto de prontuário: o que foi escrito precisa continuar visível, inclusive o que estava errado.

## Decisão

**Texto clínico só é corrigido por retificação ou anulação visíveis.** Nenhuma rota altera o texto de uma evolução. **Retificar** grava outra evolução com `replaces_id` apontando para a anterior. **Anular** marca a evolução, com motivo, e não a esconde. Só o autor ou o administrador faz uma das duas.

**Uma evolução tem no máximo uma retificação**, por índice único parcial em `replaces_id`; a segunda recebe 409 (`NOTE_ALREADY_REPLACED`). Corrige-se de novo retificando a retificação. Anulada não se retifica (`NOTE_VOIDED`), e anular a retificação não libera a anterior: escreve-se uma evolução nova.

**Problema é criado e resolvido, sem edição.** Um erro se resolve e se registra de novo.

**Texto, motivo e descrição são cifrados**, cada um com `buildProtectedAad` da própria linha. Em claro ficam paciente, atendimento, autor, datas e o tipo do problema.

**Só quem tem `clinical` alcança**, por rotas próprias: nada entra nas respostas de paciente, agenda ou painel, que a recepção consome. As alergias ativas da ficha e da tela do atendimento saem de `GET /api/patients/:id/problems`. Escrever exige `patient.clinical_notes` (planos Standard e Pró); ler e exportar o que existe, não. Paciente arquivado não recebe escrita.

**O registro profissional do autor é o atual do perfil**, lido na hora, e não uma cópia da data da escrita.

## Consequências

- Evolução e problema, mesmo anulados ou resolvidos, impedem apagar o paciente (ADR 0025).
- Autor, quem anulou e quem resolveu contam como histórico na equipe, e a pessoa não pode ser removida.
- Quem perde o perfil profissional ou troca de registro muda o que sai na impressão de evoluções antigas.
- A migration `0059` só acrescenta. A versão anterior da aplicação ignora as tabelas.
