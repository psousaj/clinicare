# CRM com etapas fixas, posição por vizinho e conversão que reaproveita o cadastro

- **Status:** Aceito.
- **Data:** 2026-12-23.

## Contexto

A 2.0 precisa acompanhar quem demonstrou interesse até virar paciente. Duas pessoas da recepção mexem no mesmo quadro, o site cria cartões sozinho e boa parte dos contatos já é paciente. O radar precisa saber o que está parado.

## Decisão

**Etapas fixas:** `new`, `contacted`, `evaluation_scheduled`, `quote`, `won` e `lost`, iguais para todas as clínicas. Perder exige motivo de lista fechada; sair de `lost` o limpa. A **última movimentação** é a criação ou a troca de etapa: reordenar, editar e converter não contam.

**Posição por vizinho.** Quem move informa a etapa e o cartão antes do qual o seu deve ficar, ou o fim; nunca um número. O servidor trava o quadro da clínica até o fim da transação, abre espaço deslocando os cartões seguintes e grava. Se o vizinho já saiu da coluna ou foi excluído, o cartão vai para o fim e a resposta avisa (`end_fallback`): a troca de etapa é o que a pessoa quis, a ordem é secundária.

**Conversão reaproveita o cadastro.** A busca usa os índices de busca exata de `patients` (telefone, e-mail e CPF informados). Um paciente ativo é vinculado; mais de um é devolvido para a pessoa escolher; nenhum cria o cadastro pelo mesmo caminho da tela de pacientes. Paciente desativado nunca é vinculado, e criar outro cadastro com o mesmo contato pede confirmação. Uma conversão por vez em cada clínica, e repetir é inofensivo.

**Proteção.** O nome fica aberto, como o do paciente. Telefone, interesse, observação e observação da perda são cifrados e não vão no quadro, só no detalhe. A auditoria guarda ids, etapas e valores.

**Site.** A oportunidade criada pelo formulário não tem autor e não consulta `patients`, então nada na resposta depende de o telefone já ser de um paciente.

**Acesso e plano.** Permissão `crm` (administrador e recepção) e funcionalidade `crm.pipeline` (plano Pró).

## Consequências

- Não há etapas personalizadas. Mudá-las pede migration.
- Os movimentos de uma clínica são feitos um de cada vez, o que basta para o volume de um quadro.
- A comparação de telefone é por dígitos iguais: com e sem o código do país não são o mesmo número, como na busca de pacientes.
- A exportação LGPD leva só as oportunidades ligadas ao paciente. A de quem nunca foi convertido fica na clínica, sem exclusão definitiva.
- A migration `0050` só acrescenta.
