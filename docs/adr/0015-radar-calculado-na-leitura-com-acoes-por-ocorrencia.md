# Radar calculado na leitura, com ações por ocorrência

As quatro listas do radar são consultas feitas quando a tela abre, sem job, fila nem tabela de itens. A agenda, o funil, os atendimentos e os pagamentos já dizem quem está em cada lista; uma cópia precisaria ser mantida em dia a cada mudança. Só o que a equipe fez é gravado, em `recovery_actions`.

Cada item tem uma **chave** estável (tipo e ids) e cada ação guarda também a **ocorrência** da situação em que foi registrada: o horário do agendamento, a movimentação do orçamento, o atendimento que venceu ou a última sessão realizada do acompanhamento. O recuperado esconde o item enquanto a ocorrência for a mesma e vale uma vez por ocorrência, por índice único; um horário, uma movimentação, um atendimento ou uma sessão nova o traz de volta. O dispensado é da chave: esconde por 30 dias civis da clínica, qualquer que seja a ocorrência.

Consequências:

- O valor recuperado do mês é o informado pela equipe, contado pela data da ação no fuso da clínica. Não é receita: o financeiro continua vindo dos pagamentos.
- O valor em jogo só existe quando há um registrado: preço do acompanhamento ligado ao horário, valor da oportunidade, preço de catálogo do procedimento ou saldo do acompanhamento. O saldo é a mesma conta do "a receber" do financeiro.
- Quem agenda ou paga sai da lista antes de alguém marcar o recuperado. Por isso os **chamados recentes** reúnem, por 30 dias civis, os itens cuja última ação é chamado e que não estão mais em lista alguma, pelas mesmas consultas. O que é marcado ali informa o contato e é gravado na ocorrência dele, não na atual. A dispensa continua sendo do item.
- A ação aceita um item que já saiu da lista. Confere-se apenas que o registro é da clínica.
- Sem `crm.pipeline`, a lista de orçamento parado vem como indisponível; sem a confirmação pelo paciente, o risco de falta continua, sem oferecer o link.
- Quem tem `crm` vê valores e, do atendimento, só o nome do procedimento, como já vê na agenda.
