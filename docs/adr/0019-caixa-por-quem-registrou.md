# Caixa do dia por quem registrou o pagamento

- **Status:** Aceito.
- **Data:** 2026-12-24.

## Contexto

A recepção recebe o paciente e o dinheiro, mas não havia como fechar o dia: o pagamento não guardava quem o registrou, e o único total recebido era o da clínica, visível só para `finance`. Mostrar esse total à recepção exporia o que outras pessoas receberam. Também não existiam débito nem a chegada do paciente.

## Decisão

**O pagamento guarda o autor** (`recorded_by_user_id`, e `deleted_by_user_id` na exclusão). O autor é fato do lançamento, como o valor: o banco recusa alterá-lo.

**O caixa** (`GET /api/reception/cash`) soma por `received_at` no dia civil da clínica, sem os excluídos, por forma de pagamento. Quem tem `finance` vê tudo, por forma e por pessoa. **Quem só tem `payments` vê apenas o que registrou** (decisão do dono), e o corte é na consulta.

**Pagamento antigo fica sem autor:** não há como saber quem recebeu. Só `finance` o vê, como "sem registro de quem recebeu".

A regra vale para o caixa. O histórico de pagamentos de um acompanhamento continua completo para quem cobra, porque o saldo e o recibo dependem dele.

**Débito** (`debit_card`) é sempre em uma parcela, conferido na API e no banco.

**Chegada é dado próprio** (`arrived_at`, `arrived_by_user_id`), não um status: `confirmed` continua significando atendimento realizado. Vale só para agendamento de hoje ainda por atender; remarcar a limpa, e a falta exige desfazê-la.

## Consequências

- O caixa não tem abertura, fechamento nem sangria, e não há pagamento dividido em duas formas. Troco é só de tela: grava-se o valor da cobrança.
- O recebimento com data retroativa entra no caixa daquela data, não no de hoje.
- Quem registrou chegada, pagamento ou exclusão passa a ter histórico e não pode ser removido da equipe, só desativado.
