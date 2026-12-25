# Parcelas são um cronograma, e a situação é calculada

- **Status:** Aceito.
- **Data:** 2026-12-24.

## Contexto

O "a receber" era um número só: preço do acompanhamento menos o que foi pago. A clínica combina em quantas vezes o paciente paga e precisa saber o que está atrasado. O pagamento continua sendo um lançamento manual contra o acompanhamento (e o avulso), com exclusão possível, e o preço de um evento muda conforme as sessões realizadas.

## Decisão

**Só o combinado é gravado** (`followup_installments`: vencimento e valor). Pago, atrasado e a vencer são calculados a cada leitura por `settle` (`apps/api/src/installments.ts`), a única conta usada pela ficha, pelo a receber, pelo radar, pelo painel e pela exportação. Os pagamentos não apontam para parcelas: quitam da mais antiga para a mais nova. Assim excluir um pagamento ou mudar o preço não deixa nada para corrigir no banco.

**Aberto de cada parcela**, com `acum` sendo a soma das parcelas até ela:

```
max(0, min(acum, preço) − max(acum anterior, recebido))
```

A especificação escrevia `min(acum, preço) − recebido`, limitado ao valor da parcela. As duas dão o mesmo resultado enquanto o preço alcança a soma das parcelas. Quando o preço cai, a da especificação passa do saldo (três de R$ 100 com preço de R$ 150 e nada pago somariam R$ 300), e a regra de que as partes somam o saldo prevaleceu.

**Sem vencimento é o resto:** saldo − atrasado − a vencer. Aparece quando não há cronograma ou quando o preço cresceu depois dele. Nenhum saldo existente ganhou data.

**Atrasada** é a que venceu antes de hoje, no dia civil da clínica. Cancelar o acompanhamento zera tudo, com o cronograma guardado.

**Gravar** troca o cronograma inteiro: de 1 a 24 parcelas somando o preço atual, conferido contra o preço que a pessoa viu (`expectedPriceCents`), com paciente e acompanhamento travados. `saveInstallments` recebe a transação, para quem cria o acompanhamento e as parcelas juntos. Gravar exige `finance.installments`; ler e remover, não.

**No radar, a dívida aparece uma vez só.** "Parcela atrasada" usa como ocorrência o vencimento mais antigo em aberto; "saldo em aberto" conta só a parte sem vencimento. A ocorrência do saldo em aberto continua sendo a última sessão, então o que já foi dispensado ou recuperado continua valendo.

## Consequências

- Não há histórico de cronogramas: trocar apaga o anterior. Cada linha guarda quem a gravou.
- Se o preço cai, as últimas parcelas encolhem ou ficam sem cobrança, sem avisar ninguém.
- Parte das parcelas quitada e o preço depois cresce: a diferença fica sem vencimento até alguém redefinir.
- O a receber lê todos os acompanhamentos com saldo e pagina por paciente na aplicação, em duas consultas. O custo cresce com o número de saldos abertos.
- Sem juros, multa, boleto ou cobrança automática.
