# Orçamento é uma fotografia do catálogo, aceita por link

- **Status:** Aceito. Entregue na 2.1 na API; as telas vêm depois.
- **Data:** 2026-12-24.

## Contexto

O funil tinha a etapa orçamento, mas nenhum orçamento: o valor era uma estimativa digitada no cartão, o preço negociado era combinado por fora e o acompanhamento nascia sempre pelo preço do catálogo.

## Decisão

**Todo orçamento pertence a uma oportunidade.** Criado pela ficha, usa a oportunidade aberta do paciente ou cria uma. Oferece um combo, um plano ou de 1 a 20 procedimentos com sessões. Os preços vêm do catálogo e a negociação é só no desconto, que administrador e recepção dão sem limite, com o autor registrado. Total = subtotal − desconto, maior que zero; entrada + parcelas = total.

**Nenhuma parcela nasce vencida.** O aceite pode chegar até o último dia da validade, então a primeira parcela não vence antes dela, conferido ao salvar e ao enviar. A entrada vence no dia do aceite e nenhuma parcela antes dela. Combo fora da vigência, pelo dia civil da clínica, não é orçado, enviado nem aberto como acompanhamento direto ou dentro de um evento (409 `COMBO_OUT_OF_VALIDITY`). O orçamento já enviado segue podendo ser aceito e aberto: vale o congelado.

**Enviado, o conteúdo não muda.** O rascunho copia o catálogo; o envio confere de novo e recusa se preço, nomes ou itens mudaram (`QUOTE_CATALOG_CHANGED`, resolvido salvando o rascunho) ou se a oferta sumiu (`QUOTE_OFFER_UNAVAILABLE`). Depois disso não há edição: cancela-se e faz-se outro. Por isso o token basta para saber o que a pessoa leu, e o aceite não precisa confirmar versão nem total. Há no máximo um enviado por oportunidade; reenviar só troca o token, sem conferir de novo catálogo nem perfil. Quando o contrato da oferta é gerado de DOCX, o envio já confere o perfil de quem atende, para o paciente não aceitar o que não poderá ser aberto.

**O link mostra pouco.** Primeiro nome, itens, valores e parcelas; nada de telefone ou dado de saúde. O banco guarda só o SHA-256 do token. Inexistente, vencido, cancelado, reenviado, sem plano, de clínica inativa, de oportunidade excluída ou de paciente arquivado respondem o mesmo 404. Depois de aceito, continua visível por 30 dias.

**O aceite** pede nome completo e o consentimento da versão vigente (uma anterior responde `CONSENT_VERSION_UNKNOWN`, e a página pede recarregar, porque o texto gravado é o de agora), e grava cifrados o nome digitado, o IP, o navegador e o texto aceito. É idempotente, leva a oportunidade para ganha, sem ator, e não registra dinheiro: o Pix da entrada é estático e só aparece depois dele.

**Toda mudança trava na mesma ordem:** quadro do CRM, paciente, oportunidade, orçamento e acompanhamento. Aceite, cancelamento, reenvio e abertura não se cruzam. Cancelar aceita `expectedStatus`, a situação que a pessoa via: se mudou, recusa (`QUOTE_STATUS_CHANGED`) em vez de desfazer um aceite que ela não viu.

**O orçamento vive no cartão.** Excluir o cartão com um aceito é recusado (`OPPORTUNITY_HAS_ACCEPTED_QUOTE`): cancela-se o orçamento ou abre-se o acompanhamento antes. Rascunhos e enviados são cancelados na mesma transação. O já aberto não segura o cartão; ele deixa de aparecer na ficha e o link sai do ar, mas continua na exportação e o acompanhamento segue.

**Abrir o acompanhamento** é uma transação só: acompanhamento com o preço negociado, cronograma (a entrada, devida no dia do aceite, e as parcelas) e, se informado, o pagamento da entrada. Repetir devolve o mesmo. Itens, preços de tabela e versão do plano são os do orçamento; contratos e anamneses seguem as regras de quando se abre, com o perfil do profissional responsável. Combo e plano viram acompanhamento do próprio tipo; lista de procedimentos vira o tipo `quote`.

**O desconto entra pelo preço do acompanhamento.** Os itens guardam o preço de tabela e o rateio por sessão é o do repasse (`itemShares`), o mesmo que o orçamento mostra à equipe.

**Plano.** `sales.quotes` (Pro) vale para toda escrita, menos cancelar; abrir também pede o que o acompanhamento direto pede. Sem o recurso, a lista continua legível e os links deixam de abrir.

## Consequências

- **O web precisa conhecer o tipo `quote`** em acompanhamentos e nos modelos de mensagem antes de a API sair.
- Cancelar não pede `sales.quotes`: a clínica que perdeu o recurso ainda libera o cartão com um aceito e o cadastro do paciente.
- Uma oportunidade perdida não revoga o link já enviado: quem não quer mais o aceite cancela o orçamento.
- O aceite prova que alguém com o link digitou aquele nome, não quem era.
- O número é o maior da clínica mais um: apagar um paciente pode liberar o número de um orçamento não aceito.

## Fora

Evento em orçamento, recusa pelo link, contraproposta, baixa automática de Pix, várias opções no mesmo orçamento.
