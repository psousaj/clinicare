# O pagamento feito ao confirmar o atendimento fica ligado ao agendamento

- **Status:** Aceito.
- **Data:** 2026-12-25.

## Contexto

A tela registra o pagamento e depois confirma o agendamento, em duas chamadas. Só a memória do navegador sabia que o dinheiro já tinha entrado: recarregar entre as duas fazia a tela oferecer a cobrança do saldo restante.

## Decisão

**O pagamento guarda o agendamento** (`payments.appointment_id`, opcional), informado em `POST /api/payments`. O agendamento tem de ser da mesma clínica, do paciente do acompanhamento pago e com um procedimento dele. O vínculo entra no que o gatilho de imutabilidade protege.

**A agenda devolve o que já entrou.** `GET /api/appointments` traz, em cada agendamento em aberto (planejado ou remarcado), `payments` sem os excluídos e sem as observações, só para quem tem a permissão `payments`.

**Um segundo pagamento não é recusado.** Entrada parcial seguida de complemento é legítima, o saldo já limita o total e a chave de idempotência cobre o reenvio. Recusar com 409 obrigaria a lançar o complemento sem vínculo, pelo Financeiro. A proteção contra cobrar duas vezes é a tela mostrar o que entrou.

A alternativa de uma única chamada que paga e confirma foi descartada: a confirmação tem recusas próprias (sessões, evento, combo fechado) e o dinheiro já recebido no balcão precisa ficar registrado mesmo quando ela falha.

## Consequências

- Nada retroativo: pagamento anterior fica sem vínculo.
- Só há vínculo com procedimento de acompanhamento. O avulso ganha o registro de cobrança apenas na confirmação (ADR 0018), então não há o que pagar antes dela.
- Cancelar ou marcar falta não mexe no pagamento: ele continua no acompanhamento, e quem devolver o dinheiro o exclui.
- O agendamento com pagamento não pode ser apagado do banco; apagar paciente já é recusado por qualquer pagamento.
