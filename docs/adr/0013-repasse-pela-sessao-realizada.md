# Repasse pela sessão realizada, com rateio do preço fechado e sem fechamento de mês

- **Status:** Aceito.
- **Data:** 2026-12-23.

## Contexto

A 2.0 precisa mostrar o resultado do mês e quanto cabe a cada profissional. A clínica vende preço fechado (combo, plano, pacote de evento), o paciente paga quando quer e o sistema não faz folha de pagamento.

## Decisão

**O repasse conta a sessão realizada, não o dinheiro recebido.** A sessão feita entra no mês do atendimento, no fuso da clínica, mesmo sem pagamento. Atendimento cancelado não conta; acompanhamento cancelado mantém o valor do que já foi feito.

**O preço fechado é rateado.** Procedimento, combo e plano dividem o preço contratado entre os itens por preço da sessão × sessões e, dentro do item, em partes iguais; os centavos restantes vão para o último item e a última sessão, então a soma das sessões é o preço contratado, mesmo em meses diferentes. Evento não tem preço contratado: avulso vale o preço da sessão e o pacote só vale quando feito inteiro. Para saber o valor de uma sessão são lidos todos os itens e atendimentos do acompanhamento.

**Percentual por pessoa e data de início**, em pontos-base (`professional_commissions`). Vale o de início mais recente até o dia do atendimento. O repasse é arredondado por sessão, para a soma das linhas bater com o total. Só administrador e profissional recebem percentual; quem foi desativado continua nos meses em que atendeu.

**Cálculo gerencial, refeito a cada leitura.** Não há fechamento de mês, valor gravado nem pagamento gerado. Sessão sem profissional e sessão sem percentual aparecem separadas.

**Acesso e plano.** Despesas, relatório e repasse exigem a permissão `finance` e a funcionalidade `finance.reports` (plano Pró). O recibo exige `payments` e não depende de plano.

**Texto livre da despesa cifrado.** A descrição e o motivo da exclusão costumam citar pessoas (salário, reembolso, prestador) e não são usados em busca nem ordenação, então ficam cifrados como as demais notas. A auditoria guarda categoria, valores, datas e os nomes dos campos alterados.

## Consequências

- Mudar um percentual com data passada, cancelar ou registrar atendimento retroativo muda o repasse de meses já vistos. Quem precisar de um valor congelado deve guardar o que pagou fora do sistema, por exemplo como despesa.
- Se o paciente não pagar, o repasse continua calculado sobre a sessão feita.
- O relatório mostra "a receber" e despesas em aberto como posição de hoje, não do mês consultado.
- A migration `0049` só acrescenta.
