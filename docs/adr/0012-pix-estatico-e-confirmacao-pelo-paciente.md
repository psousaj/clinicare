# Pix estático sem provedor, confirmação pelo paciente separada do status e envio manual pelo WhatsApp

- **Status:** Aceito.
- **Data:** 2026-12-23.

## Contexto

A 2.0 precisa que a clínica cobre por Pix, mande mensagens prontas e saiba, na véspera, quem vai comparecer, sem contratar provedor de pagamento nem API de mensagens.

## Decisão

**Pix estático, sem baixa automática.** A clínica cadastra a própria chave, o nome e a cidade do recebedor (`clinic_pix_settings`; a chave fica cifrada). O sistema monta o BR Code do manual do Banco Central (`@clinicare/config/pix`) com o valor pedido, sem descrição nem nome de paciente. A cobrança não grava nada e o sistema não sabe se o dinheiro caiu: quem cobra confere no banco e registra o recebimento pelo pagamento de sempre. A cobrança usa a mesma conferência de estado e saldo do registro do pagamento. Só quem gerencia a clínica vê e altera a chave; cada alteração vai para a auditoria, sem a chave.

**Envio manual pelo `wa.me`.** O sistema não envia mensagem: monta o link `https://wa.me/55…` com o texto pronto e a pessoa envia do próprio WhatsApp. Os textos padrão e a lista fechada de variáveis de cada tipo ficam no código (`@clinicare/config/whatsapp`); o banco guarda só o que a clínica mudou. Linha com variável sem valor é omitida no preenchimento.

**Confirmação é um dado próprio.** O status `confirmed` do agendamento já significa atendimento realizado e não muda. A confirmação do paciente fica em `appointment_confirmations`: hash do token, o início do atendimento como validade, o instante da confirmação e a revogação. O link é gerado só na véspera (dia civil seguinte, no fuso da clínica). Abrir a página não confirma, porque a pré-visualização do link abre a página sozinha; só o `POST` confirma. Remarcar o horário, cancelar, marcar falta ou excluir revoga na mesma transação; trocar o profissional não. A validade é comparada com o início atual do agendamento, então um horário alterado por outra via (por exemplo, a versão anterior da aplicação depois de um rollback) também não aproveita link nem confirmação antigos.

**Rota pública mínima.** A página mostra clínica, primeiro nome, data e hora. Token inexistente, vencido, revogado, de clínica inativa ou sem o recurso têm a mesma resposta. As respostas com dados saem com `no-store` (a logo, com `private, no-cache`), as rotas têm limite por IP na memória do processo e o token não é registrado em log.

**Planos.** `finance.pix_charge` e `appointments.patient_confirmation` entram em Standard e Pró. Sem a segunda, os links simples de WhatsApp continuam com o texto padrão, os textos da clínica ficam preservados sem uso e o que o paciente já confirmou continua visível.

## Consequências

- Pagamento e confirmação continuam dependendo de conferência humana; comprovante enviado pelo paciente pode ser falso.
- O limite por IP não é compartilhado entre instâncias da API.
- Quem tiver o link vê o primeiro nome e o horário e pode confirmar, até o início do atendimento.
- As migrations `0047` e `0048` só acrescentam.
