# Link de assinatura do contrato pelo WhatsApp da clínica

- **Status:** Aceito.
- **Data:** 2026-12-26.
- **Emenda:** estende o [ADR 0028](0028-whatsapp-automatico-por-clinica.md) ao contrato que espera a assinatura do paciente.

## Contexto

Depois de gerar os documentos, alguém precisa copiar o link de cada contrato e mandar ao paciente. A clínica que já conectou o número pode deixar o sistema fazer isso.

## Decisão

**Ligado por escolha.** `auto_contract` nasce desligado, e ligar grava a hora (`auto_contract_since`): o que já esperava assinatura antes não é enviado. Desligar e ligar de novo conta da última vez. Também há o botão de enviar, em cada contrato, que não depende dessa opção. Os dois exigem `whatsapp.automation`, `contracts.patient_signatures` e o recurso da oferta, conferidos de novo logo antes de enviar.

**Uma mensagem por acompanhamento.** Cada contrato tem o próprio processo de assinatura e o próprio link; a mensagem automática lista todos, com o título de cada um, e espera enquanto algum do mesmo acompanhamento estiver sendo gerado. O botão envia só o contrato pedido.

**Documento regerado.** Publicar uma versão nova do modelo (ou reprocessar) troca o contrato aplicado. "O mesmo contrato" é o mesmo modelo no mesmo acompanhamento, e o documento novo só vai sozinho se: (a) um anterior já tinha ido pelo WhatsApp, automático ou pelo botão, porque o link morreu; ou (b) o contrato ficou pronto para assinar pela primeira vez depois de ligar. O que já esperava antes e nunca foi continua sem ir, por mais vezes que seja regerado. Envio sem confirmação (sem resposta a tempo, ou interrompido) conta como ido: o paciente pode estar com o link. A regra (a) vale mesmo que a regeração tenha sido com o envio desligado. Tudo é calculado das linhas já gravadas, sem coluna nova.

**Telefone corrigido.** A página pede os 4 últimos dígitos gravados no processo de assinatura. Quem gera um link (o envio pelo WhatsApp ou o "Copiar link") confere com o cadastro, pela mesma regra. Se os dígitos mudaram e **nada foi feito com o código antigo** (ninguém o digitou certo, e não há prévia, operação nem tentativa externa), grava o código do número novo, **revoga os links anteriores**, que podem ter ido para o número errado, e registra `phone_updated` no histórico da assinatura, sem telefone; tudo na mesma transação que cria o link novo. A cópia da identificação usada numa confirmação não muda, porque ainda não houve nenhuma. Se o código antigo já foi usado, nada é alterado: o botão e o "Copiar link" respondem 409 `CONTRACT_PHONE_CHANGED`, o automático pula o contrato, e a saída é gerar o documento de novo.

**No máximo uma vez por documento gerado.** `whatsapp_contract_deliveries` (única por contrato aplicado) é gravada antes do envio, com o acompanhamento travado, depois de conferir que o contrato ainda espera o paciente. Sem telefone, nome, link ou texto guardado.

**Enviar não revoga link**, a não ser quando os dígitos mudam. Só o resumo do token é guardado, então o link anterior não pode ser repetido: cada envio cria mais um, válido por 7 dias. O que a equipe copiou à mão continua abrindo. Por isso, assinar revoga **todos** os links do participante. Um link revogado em que os dígitos nunca foram conferidos é recusado sem pedi-los; o conferido continua servindo para quem assinou ler o documento. Falha certa revoga os links criados para aquele envio; sem resposta a tempo, eles ficam. "Copiar link" continua revogando os anteriores, inclusive o que foi pelo WhatsApp.

**Sem confirmação não é falha.** A leitura do acompanhamento devolve `whatsapp.status` `sent`, `failed` (só a recusa certa) ou `unconfirmed` (sem resposta a tempo, erro depois do pedido ou envio interrompido), para a equipe conferir no celular da clínica antes de mandar de novo. O botão responde 503 nos dois casos de erro.

**Horário e ritmo.** O automático sai assim que o documento fica pronto, das 8h às 20h no fuso da clínica, todos os dias; fora disso, na próxima abertura. Gerar o documento só avisa a rodada e não espera por ela; a rodada periódica cobre o que o aviso perder. Valem a trava, a consulta do número, o limite de 30 por rodada, o intervalo e a parada em três falhas certas do ADR 0028, contadas junto com as confirmações. O contrato passa na frente.

**Um envio por vez em cada número.** Rodada e botão disputam a mesma vez: em fila no processo e, entre processos, por um prazo em `clinic_whatsapp.sending_until`, que expira sozinho. O botão não respeita a janela de horário, ignora cliques repetidos por 30 segundos e aceita 20 envios por clínica a cada 10 minutos.

## Consequências

- Um paciente pode ter vários links válidos para o mesmo contrato até assinar ou até vencerem.
- O código só é atualizado quando alguém gera um link. Até lá, os links que já existem continuam pedindo os dígitos antigos.
- Só os 4 dígitos são guardados: uma correção que não os muda (o DDD, por exemplo) não é percebida, e o link anterior continua valendo.
- Se o telefone do cadastro já estava errado na geração, quem recebe a mensagem consegue abrir o documento: o código pedido são os últimos dígitos do próprio número que recebeu.
- Contratos antigos só em PDF, sem documento aplicado, ficam de fora.
- A migration `0068` só acrescenta; a versão anterior roda sobre ela, sem enviar contratos. Ela não consegue, porém, apagar uma clínica: não conhece a tabela nova e recusa com `TABLE_UNCLASSIFIED`. Depois de um rollback, não apague clínicas.

## Emenda — 2026-12-26 (telefone corrigido revoga os links na hora, versão 2.6)

Corrigir o cadastro não mexia nos links: até alguém gerar outro, quem recebeu a mensagem no número errado continuava abrindo o documento. Agora a própria edição do paciente cuida disso, na mesma transação (`applyPatientPhoneChange`, o único caminho para uma mudança de telefone; qualquer outro que venha a existir precisa passar por ela).

**O que é uma troca.** Muda o destinatário do WhatsApp: compara-se o número inteiro, não os quatro dígitos. Acrescentar o 55, pontuar, ou escrever o celular com ou sem o nono dígito não é troca. Apagar o telefone é.

**Quem ainda não terminou de assinar recomeça pelo número novo**, tenha ou não usado o código, e mesmo que a clínica já tenha assinado. Na mesma transação:

- todos os links do participante são revogados **e vencem na hora**: a página aberta, o PDF e o histórico param no pedido seguinte. Só revogar não bastaria: um link revogado em que os dígitos foram conferidos volta a servir o documento depois da assinatura, e quem os conferiu pode ser o dono do número errado;
- o que ficou pela metade não pode mais ser concluído: a assinatura preparada vira recusada (`rejected`, motivo `PHONE_CHANGED`), a prévia vence e a tentativa pelo GOV.BR é cancelada, mesmo com o retorno já recebido. Uma confirmação que já estava gravando termina antes da correção, ou é recusada;
- os dígitos passam a ser os do número novo, mesmo que sejam iguais aos anteriores, com `phone_updated` (canal `cadastro`). Se o código anterior já tinha sido conferido, ou algo tinha começado com ele, o registro leva `previousCodeUsed`, sem telefone nem resumo dele.

Nada do que já aconteceu é apagado: as tentativas e os eventos continuam no histórico, com as horas deles, e a assinatura que vier colhe a própria evidência, com o link e o código novos. Sem telefone, os links param e o que estava pela metade é descartado; os dígitos só mudam quando houver um número.

**Assinado não muda.** Nenhum registro de participante que já assinou é tocado, inclusive o do representante da clínica no mesmo documento. Isso é possível porque nada da assinatura concluída depende do código do paciente nem das tentativas dele: evidências e revisões de assinatura são por participante, e só uma confirmação concluída entra na cadeia de revisões do documento, que continua de onde a clínica a deixou.

**`CONTRACT_PHONE_CHANGED` deixa de existir.** Enviar e "Copiar link" não recusam mais por causa do telefone. `alignPhoneCode` aplica a mesma regra ao telefone que mudou antes da 2.6. A única diferença é que a rodada automática não mexe sozinha, nesse caso antigo, em quem já tinha começado a assinar: quem faz isso é o botão ou o "Copiar link".

**Sem deadlock com a assinatura.** A edição trava o paciente e depois os acompanhamentos, em ordem de id; a assinatura começa pelo acompanhamento. A gravação do retorno do GOV.BR e a publicação de uma versão do modelo, que não os travavam antes de mexer nos contratos, passaram a travar, na mesma ordem. A importação do retorno confere o link de novo na hora de gravar, porque a validação é demorada e corre sem trava.

**Nada é enviado por causa da correção.** Quem já tinha recebido continua contando como enviado, e sem confirmação também. O que com certeza não saiu (número sem WhatsApp ou recusa certa do serviço, sem envio anterior) não chegou a ninguém: o registro é apagado, e o envio automático vale para o número novo pelas mesmas regras, uma vez. O mesmo se o telefone é corrigido com o envio em andamento e ele falha com certeza. Apagar o registro também tira essa falha da conta das três seguidas do dia. Um contrato nunca enviado continua na fila do envio automático.

**Clique repetido.** O botão só trata como repetido o envio de há menos de 30 segundos cujo link ainda abre. Depois de corrigir o telefone, enviar de novo manda para o número novo.

**Resposta e leitura.** `PUT /api/patients/:id` devolve `revokedContractLinks`, os contratos à espera da assinatura que perderam um link. No acompanhamento, `whatsapp.linkRevoked` diz que já não há link válido do paciente enquanto o contrato espera por ele, seja por revogação ou por ter vencido. O "Copiar link" feito depois deixa um link válido, e o campo volta a `false`.

Substitui, acima, o parágrafo "Telefone corrigido", o "a não ser quando os dígitos mudam" de "Enviar não revoga link" (o envio não revoga; quem revoga é a correção) e as duas consequências sobre o código atualizado só ao gerar um link e a correção que não muda os quatro dígitos.
