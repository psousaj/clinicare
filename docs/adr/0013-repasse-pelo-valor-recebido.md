# Repasse pelo valor recebido, com rateio do preço fechado e sem fechamento de mês

- **Status:** Aceito.
- **Data:** 2026-12-23.

## Contexto

A 2.0 precisa mostrar o resultado do mês e quanto cabe a cada profissional. A clínica vende preço fechado (combo, plano, pacote de evento), o paciente paga quando quer e o sistema não faz folha de pagamento.

## Decisão

**O repasse conta só o que o paciente já pagou.** Nas palavras do dono do produto: "O profissional recebe conforme o paciente paga. Se pagou metade do combo, conta metade do valor das sessões feitas." A primeira versão desta decisão contava toda sessão realizada; mudou antes da publicação da 2.0 porque a clínica repassaria dinheiro que ainda não recebeu.

- Valor liberado de uma sessão até um instante = valor da sessão × min(recebido do acompanhamento até ali, total devido) ÷ total devido, se a sessão já foi realizada; senão, zero. Total devido é o preço do acompanhamento, o mesmo do saldo na tela de recebimentos; com zero, nada é liberado.
- Repasse acumulado = valor liberado × percentual, arredondado uma única vez (meio centavo para cima). O do mês é o acumulado no fim do mês menos o do começo, no fuso da clínica; o valor liberado no mês segue a mesma conta. Assim os meses somam exatamente o repasse cheio quando tudo está pago.
- O pagamento parcial vale na mesma proporção para todas as sessões já feitas, de qualquer mês e profissional. Pago adiantado libera no mês da sessão; pago depois, no mês do pagamento. Recebido sem sessão realizada não gera repasse.
- O mês corrente vai até agora: sessão ou pagamento com data futura ainda não conta.
- Pagamento excluído nunca existiu, como no relatório mensal. `payment_relations` (ajuste e estorno) não é gravada por nenhuma tela e, como no relatório, não entra na conta: estorno é a exclusão do pagamento.
- Atendimento cancelado não conta; acompanhamento cancelado mantém, na mesma proporção, o que foi feito e pago.

**O preço fechado é rateado.** Procedimento, combo e plano dividem o preço contratado entre os itens por preço da sessão × sessões e, dentro do item, em partes iguais; os centavos restantes vão para o último item e a última sessão, então a soma das sessões é o preço contratado, mesmo em meses diferentes. Evento não tem preço contratado: avulso vale o preço da sessão e o pacote só vale quando feito inteiro; o preço do acompanhamento acompanha a soma do que foi realizado, e é ele o total devido. Para saber o valor de uma sessão são lidos todos os itens e atendimentos do acompanhamento.

**Percentual por pessoa e data de início**, em pontos-base (`professional_commissions`). Vale o de início mais recente até o dia do atendimento, mesmo que o pagamento venha depois. Só administrador e profissional recebem percentual; quem foi desativado continua nos meses em que atendeu.

**Cálculo gerencial, refeito a cada leitura.** Não há fechamento de mês, valor gravado nem pagamento gerado. Sessão sem profissional e sessão sem percentual aparecem separadas.

**Acesso e plano.** Despesas, relatório e repasse exigem a permissão `finance` e a funcionalidade `finance.reports` (plano Pró). O recibo exige `payments` e não depende de plano.

**Texto livre da despesa cifrado.** A descrição e o motivo da exclusão costumam citar pessoas (salário, reembolso, prestador) e não são usados em busca nem ordenação, então ficam cifrados como as demais notas. A auditoria guarda categoria, valores, datas e os nomes dos campos alterados.

## Consequências

- Excluir um pagamento, mudar um percentual com data passada, cancelar ou registrar atendimento retroativo muda o repasse de meses já vistos. Quem precisar de um valor congelado deve guardar o que pagou fora do sistema, por exemplo como despesa.
- Se o paciente não pagar, não há repasse sobre a parte não paga.
- No evento, o total devido é o realizado de hoje: registrar ou cancelar uma sessão dele depois muda a proporção em meses já vistos.
- O arredondamento é por sessão: a soma das linhas pode diferir do recebido em alguns centavos até a quitação.
- A consulta parte dos acompanhamentos com pagamento ou sessão no mês e calcula sobre todo o histórico deles.
- O relatório mostra "a receber" e despesas em aberto como posição de hoje, não do mês consultado.
- A migration `0049` só acrescenta.
