# Atendimento avulso realizado gera um registro interno de cobrança

- **Status:** Aceito.
- **Data:** 2026-12-23.

## Contexto

O domínio já dizia que o avulso é cobrado e tem um "registro interno de cobrança de uma sessão, sem ser um acompanhamento" (`CONTEXT.md`), mas nada o criava: o avulso não aparecia no "a receber", não aceitava pagamento e entrava no repasse sem valor. Nas palavras do dono do produto: "Todo avulso novo realizado gera uma cobrança com o preço do procedimento. Os antigos ficam como estão."

## Decisão

**O registro é um `followups` de `offer_type = 'procedure'`**, com um item de uma sessão já realizada, criado na mesma transação da baixa (confirmação do agendamento ou registro direto). Nome e preço do procedimento são os do momento da realização. Nasce `completed`: não oferece sessão a agendar e fica fora do índice que impede duas ofertas iguais em aberto. Só a realização cria o registro; agendar, faltar e desmarcar não criam. Sem migration: o esquema já aceitava o tipo, e a API nunca permitiu abri-lo por `POST /api/followups`.

Assim saldo, pagamento, Pix, recibo, relatório, repasse e radar passam a valer para o avulso sem uma segunda conta. A alternativa, uma tabela própria de cobrança, exigiria que pagamentos apontassem para dois lugares.

**É cobrança, não acompanhamento.** Não entra no histórico como acompanhamento, não conta como acompanhamento nem como sessão contratada no relacionamento, e não exige funcionalidade de plano (o Free realiza, recebe e cancela). O atendimento responde `standalone: true`, com ou sem registro. `GET /api/followups` inclui os registros, porque é de onde a tela de recebimentos cobra; quem lista acompanhamentos filtra por `offerType`.

**Cancelar o atendimento cancela o registro**, com o mesmo motivo, em vez de reabri-lo como sessão a fazer. Os pagamentos ficam, como no cancelamento de um acompanhamento: continuam no recebido e no recibo, o saldo sai do "a receber", novos pagamentos são recusados e o repasse daquele atendimento deixa de existir, inclusive em meses já vistos. Quem devolver o dinheiro exclui o pagamento.

**Procedimento sem preço** gera o registro com zero: nada a receber e nenhum pagamento aceito.

**Reenvio do registro direto.** `POST /api/attendances` aceita um `id` gerado no navegador; repetir o mesmo envio devolve o atendimento gravado, e o mesmo id com outro conteúdo, inclusive outro profissional ou outra duração, é 409 (`ATTENDANCE_ID_CONFLICT`). Profissional ou duração omitidos valem o que a API usaria: a pessoa logada e a duração padrão do procedimento no primeiro envio, congelada no item da cobrança. Sem `id`, cada envio é um atendimento e uma cobrança.

## Consequências

- Nada retroativo: avulso antigo continua sem registro, sem cobrança e sem valor no repasse.
- A lista de acompanhamentos ganha uma linha por avulso realizado. Ela passou a ser lida em lote, mas continua sem paginação.
- Preço digitado errado no catálogo fica na cobrança; a correção é cancelar o atendimento e registrar de novo.
- Se o avulso com preço errado **já foi pago**: excluir o pagamento, cancelar o atendimento, registrar de novo e lançar o pagamento no registro novo (ele não migra sozinho).
