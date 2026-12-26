# Arquivar e apagar paciente

- **Status:** Aceito. Entregue na 2.1 na API.
- **Data:** 2026-12-24.
- **Emendado por:** [ADR 0027](0027-encerramento-de-clinica.md): a retenção vale enquanto a clínica usa o serviço.

## Contexto

Havia uma rota só, `DELETE /api/patients/:id`, com o nome de exclusão: gravava `deleted_at`, qualquer papel a usava, não deixava auditoria e só olhava pendências. Quem a usava deixava para trás saldo no "a receber", agendamentos, links de anamnese e oportunidades. E quem cadastrou uma pessoa por engano não tinha como apagá-la.

## Decisão

**São duas operações, só do administrador** (`patients.remove`). Só se apaga quem não tem registro clínico ou financeiro; os demais são arquivados. `GET /api/patients/:id/removal` diz qual cabe e por quê.

**Arquivar** usa `patients.deleted_at`, sem migration, com auditoria `patient.archive` (ids e valores, sem nome).

- É recusado com acompanhamento aberto, contrato pendente de um acompanhamento aberto, agendamento sem baixa ou pendência não resolvida. O contrato de um acompanhamento encerrado não conta: ele não pode mais ser assinado.
- Saldo em aberto é permitido com confirmação explícita (`acceptOpenBalance`), por decisão do dono. O saldo sai do "a receber".
- Os links de anamnese não respondidos são revogados e não voltam com a reativação. Orçamentos não aceitos, quando existirem, são cancelados na mesma transação.
- A pessoa sai de listas, busca, agenda, radar, CRM, painel e "a receber". O que foi recebido e produzido continua no relatório, no repasse, nos recibos, no histórico e na exportação.
- A ficha fica só para leitura: as escritas da equipe e as respostas de anamnese respondem 409 `PATIENT_ARCHIVED` ou deixam de achar o link. **Arquivado não recebe pagamento**, nem de dívida antiga: o saldo saiu do "a receber", e aceitar dinheiro ali mudaria um número que ninguém vê. Para receber, reativa-se o cadastro.
- **Reativar** é recusado (`PATIENT_CONTACT_IN_USE`) quando o e-mail, o telefone ou o CPF já está em outro cadastro ativo, pela mesma unicidade dos cadastros ativos.

**Toda escrita trava o paciente antes** (`requireActivePatient`), para não correr junto com o arquivamento. A ordem de travas é: consultiva, paciente, acompanhamento.

**Apagar** (`POST /api/patients/:id/erase`) só cabe a quem não tem atendimento (inclusive cancelado), acompanhamento, pagamento, anamnese respondida, evolução, problema, anexo (inclusive excluído) ou orçamento aceito. Vale para o arquivado também. Pede o nome completo (sem diferenciar maiúsculas nem espaços a mais; acento conta).

- Numa transação só: trava o quadro do CRM, o paciente e os registros dele, confere tudo de novo e remove consentimentos, confirmações, itens, ações do radar, orçamentos, oportunidades ligadas (e seus eventos), agendamentos, anamneses não respondidas, pendências e o cadastro. O link público de confirmação trava o agendamento e não o paciente, por isso os registros também são travados.
- Nunca usa `ON DELETE CASCADE`: uma tabela esquecida faz a chave estrangeira falhar e nada é apagado.
- Toda tabela ligada ao paciente está classificada em `PATIENT_TABLES` (impede apagar ou é apagada junto); um teste que lê o catálogo do PostgreSQL falha quando surge uma sem classificação.
- Nada do que é apagado tem arquivo no storage (anexos, fotos e documentos ficam debaixo do que impede apagar). Se passar a ter, o objeto vai para a fila de limpeza e é apagado só depois do commit.
- A auditoria `patient.erase` guarda id e contagens, sem nome. Repetir responde 404.

## Consequências

- `DELETE /api/patients/:id` deixou de existir, para uma aba antiga não apagar nada de verdade.
- Quem já estava desativado passa a ser "arquivado" e sai também do "a receber", do painel, da agenda, do CRM e das assinaturas pendentes. O número na tela muda na atualização.
- A rota antiga não conferia acompanhamento nem agendamento. Cadastro desativado com algo em aberto fica fora das telas e não aceita baixa nem cancelamento: para resolver, reativa-se, conclui-se e arquiva-se de novo. O link de assinatura de um contrato que tenha ficado pendente nesses cadastros continua valendo até expirar.
- Leitor novo de dado de paciente precisa decidir se é operacional (filtra os arquivados) ou histórico (não filtra).
- Apagar só se desfaz por backup. As faltas e os cancelamentos do cadastro apagado somem dos meses passados no relatório gerencial.
