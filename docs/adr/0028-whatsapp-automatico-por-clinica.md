# WhatsApp automático por clínica

- **Status:** Aceito.
- **Data:** 2026-12-26.
- **Emenda:** substitui, para a confirmação de presença, o "envio só manual" do [ADR 0012](0012-pix-estatico-e-confirmacao-pelo-paciente.md). Cobrança, retorno e recuperação continuam manuais.
- **Estendido:** o link de assinatura do contrato também pode sair pelo número conectado, com horário próprio e a mesma contagem de falhas ([ADR 0029](0029-contrato-pelo-whatsapp-da-clinica.md)).

## Contexto

A confirmação da véspera depende de alguém lembrar de enviar uma a uma. A API oficial do WhatsApp exige cadastro na Meta, modelos aprovados e cobrança por conversa, o que não cabe numa clínica pequena.

## Decisão

**Cada clínica conecta o próprio número por QR code**, como um aparelho conectado, numa instância do [WuzAPI](https://github.com/asternic/wuzapi) 1.1.2 (biblioteca whatsmeow). É uma conexão **não oficial**: o WhatsApp pode bloquear o número, e a tela avisa antes de conectar. O WuzAPI roda como serviço próprio, sem porta publicada, com banco separado (`clinicare_whatsapp`), sem webhook, sem eventos e sem histórico. O recurso é `whatsapp.automation`, só no Pró. Sem `WHATSAPP_API_URL` e `WHATSAPP_ADMIN_TOKEN` a aplicação funciona como antes.

**Segredo e estado ficam em `clinic_whatsapp`**, uma linha por clínica, com o token da instância cifrado. Desconectar não depende do plano. Sem resposta do WuzAPI a linha fica e a operação falha: apagar a linha deixaria uma sessão viva que ninguém encontra. Encerrar ou apagar uma clínica desconecta antes, e para com erro se não conseguir.

**Envio na véspera.** A cada 5 minutos, de segunda a sábado, das 9h às 18h no fuso da clínica, para os agendamentos de amanhã (no sábado, também os de segunda). Só quem tem telefone utilizável, ainda não confirmou, não tem link vivo (alguém enviou à mão, e gerar outro o invalidaria) e não teve envio para aquele horário. No máximo 30 por clínica em cada rodada, com 20 a 60 segundos entre as mensagens. Antes de cada uma, o número é consultado no WhatsApp, com e sem o nono dígito: sem conta, o envio fica como falho, sem link; sem resposta da consulta, nada é gravado. Três falhas certas de envio seguidas param a clínica até o dia seguinte. Uma trava consultiva deixa uma só instância da API enviando.

**No máximo uma vez.** A linha de `whatsapp_deliveries` (única por agendamento e horário) e o link são gravados antes do envio. Uma queda no meio deixa o envio como falho, e nunca é repetido. Falha certa revoga o link, e a tela mostra que a confirmação não foi enviada; sem resposta a tempo, o link fica, porque o paciente pode tê-lo recebido. Não há reenvio automático: quem resolve é a equipe, pelo botão de sempre.

**Sem conteúdo guardado.** O Clínicare guarda o agendamento, o horário e o resultado do envio, sem telefone, nome ou texto. Com histórico 0, o WuzAPI não grava mensagens enviadas nem recebidas.

## Consequências

- O número da clínica pode ser bloqueado pelo WhatsApp, sem aviso e sem recurso garantido. Os limites de volume e o intervalo reduzem o risco, não o eliminam.
- O banco do WuzAPI guarda as credenciais da sessão e, para a criptografia do WhatsApp, identificadores (números) de quem trocou mensagem com a clínica, até a instância ser apagada. Apagar um paciente não os remove.
- Uma mudança no protocolo do WhatsApp pode exigir atualizar o WuzAPI. A imagem é fixada por digest.
- A desconexão feita no celular é percebida na consulta seguinte; a lista de confirmações mostra o último estado registrado.
- A migration `0066` só acrescenta.
