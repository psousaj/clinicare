# Equipe com acessos separados: papéis fixos em código, negação por padrão e convites

- **Status:** Aceito.
- **Data:** 2026-12-23.
- **Substitui:** a parte do [ADR 0007](0007-tenancy-compartilhada-cadastro-independente.md) que deixava convites, equipes e novos papéis para o futuro, e a regra de conta única do `CONTEXT.md`.

## Contexto

Até a 1.x cada clínica tinha uma conta administrativa. A 2.0 precisa que profissionais e recepção entrem com login próprio, sem que a recepção receba dado clínico.

## Decisão

**Papéis fixos em código.** `user_tenant_memberships.role` é `admin`, `professional` ou `reception`, e o vínculo ganha `active`. A matriz de permissões vive em `apps/api/src/permissions.ts`, não no banco: não há papéis personalizados nem permissão por pessoa.

**Negar por padrão.** Uma única guarda em `/api/*` resolve a sessão e consulta o mapa rota → permissão. Rota sem mapeamento responde 403 (`CLINIC_PERMISSION_REQUIRED`), inclusive caminho inexistente. As exceções públicas ou da própria conta são uma lista fechada. Um teste percorre `app.routes` e falha se faltar mapeamento. Quem não tem `clinical` recebe as respostas sem os campos clínicos, cortados no servidor, e não consegue gravá-los.

**Dinheiro recebido é de quem cobra.** Sem `payments`, a API omite as chaves de valores recebidos e a receber em acompanhamentos, histórico e relacionamento do paciente, em leituras e em respostas de escrita. A chave sai em vez de vir vazia ou zerada, para não parecer saldo devido. O preço da oferta continua visível.

**Vínculo inativo não é conta sem clínica.** Desativar ou reduzir o acesso encerra as sessões. A pessoa desativada continua vinculada: não passa pelo onboarding nem ganha outra clínica. Toda mudança de equipe trava a linha do tenant, ninguém altera o próprio acesso e a clínica nunca fica sem administrador ativo.

**Convite com dois tokens.** `clinic_invitations` guarda só os hashes, vale sete dias, admite um pendente por e-mail e clínica, e o e-mail fica cifrado. O token enviado por e-mail prova a posse do endereço e cria a conta já confirmada; o do link copiável cria a conta e exige a confirmação normal. Reenviar troca os dois. Quem já tem conta precisa estar logado com o mesmo e-mail, e conta vinculada a outra clínica é recusada: a seleção entre várias clínicas continua fora. Convites de quem deixa de ser administrador ativo são revogados.

**Auditoria da clínica.** `clinic_audit_log` registra ator, ação, alvo e detalhes sem dado pessoal, na mesma transação da ação. Outras funcionalidades reutilizam a tabela por `recordClinicAudit`.

**Só em plano pago.** A equipe é a funcionalidade `team.members` (Standard e Pró, nunca Free), conferida a cada requisição pelas funcionalidades efetivas, com as exceções da clínica. Sem ela (Free, assinatura pausada ou inativa, ou exceção `revoke`) entra só **um** administrador: entre os ativos com e-mail confirmado, o de vínculo mais antigo (`created_at`, desempate por `user_id`); só se nenhum tiver confirmado, o ativo mais antigo, para que um convite nunca confirmado não tranque a clínica. Se ele for desativado, vale o próximo. Os demais administradores, profissional e recepção recebem 403 `TEAM_PLAN_REQUIRED`, e `/api/account/state` responde `team-plan-required`. Substitui a regra anterior, em que administrador nunca era bloqueado. O login continua funcionando, e vínculos, papéis, convites, sessões e histórico são preservados: o acesso volta sozinho quando o recurso volta. Ficam bloqueados convidar, reenviar, aceitar convite (sem consumir o token), mudar papel e reativar; o administrador principal ainda lista, desativa e revoga, e a regra do último administrador ativo continua valendo. O principal só é consultado quando falta o recurso. `GET /api/team` informa `planBlocked` por pessoa.

**Quem atende.** `appointments.professional_user_id` e `attendances.performed_by_user_id` são opcionais e apontam para o vínculo da clínica. Registros anteriores ficam sem profissional.

**Assinatura em nome da clínica.** Continua exclusiva do administrador, como antes da equipe. Profissional gera, acompanha e baixa documentos. O link do participante representante só é devolvido a quem tem `clinic.manage`, e as rotas públicas de assinatura o recusam: o representante age apenas pela sessão do painel.

**Quem gera o contrato.** O nome e o registro no contrato continuam sendo os de quem o gera (quem cria o acompanhamento, ou quem pede a geração ou o reprocessamento), não os de quem vai atender. Quando a oferta tem contrato a gerar e essa pessoa não tem perfil profissional, a criação do acompanhamento é recusada antes de gravar (409 `PROFESSIONAL_PROFILE_REQUIRED`), inclusive para administrador.

**Atendimento realizado não muda.** Um agendamento `confirmed` não aceita mudança de status, horário, itens ou profissional, e um encerrado (`cancelled` ou `no_show`) não troca de profissional. Corrigir um atendimento continua sendo cancelar o atendimento, que devolve a sessão sem reabrir o agendamento.

**Recuperação de senha.** Usa o fluxo nativo do Better Auth, com e-mail pelo Resend: link de uma hora e uso único para `/redefinir-senha`, no máximo três envios por hora por e-mail. O envio corre fora da requisição e a resposta é sempre a mesma, para não revelar se a conta existe. Redefinir encerra as sessões, dispensa a troca de senha inicial e invalida os outros links pendentes; não confirma o e-mail, não faz login e não contorna vínculo inativo, clínica inativa ou falta de plano.

**Remover não é desativar.** Só se remove o vínculo de quem nunca confirmou o e-mail e não tem histórico na clínica; a conta continua existindo. Histórico é tudo o que aponta para a pessoa (`apps/api/src/team-history.ts`): agendamento, atendimento, perfil profissional, assinatura, convite enviado, pedido ou evento de assinatura do SaaS e auditoria como ator. A única exceção é o que o próprio aceite do convite grava (`accepted_by_user_id` e a auditoria `team.invitation.accept`): sem ela ninguém convidado seria removível. Por isso essas duas referências apontam para a conta, e não para o vínculo (migration `0045`). O registro de ações do operador da plataforma não conta. Quem remove é um administrador ativo diferente do alvo, então a clínica nunca fica sem administrador.

## Consequências

- Toda rota nova em `/api/*` precisa declarar a permissão, ou não funciona.
- A migration `0044` só acrescenta: vínculos existentes continuam `admin` e ativos. A `0045` troca duas chaves estrangeiras para a conta.
- Uma referência nova à pessoa (coluna ou snapshot) precisa entrar em `team-history.ts`.
- Um agendamento ainda pode apontar para um profissional que o plano impede de entrar: o vínculo continua ativo e o histórico não muda.
- Voltar para a 1.x depois de criar membros não administradores exige desativá-los antes: a 1.x recusa papéis diferentes de `admin`, mas ignora `active`, então um administrador desativado voltaria a entrar. Vínculos não são apagados, porque o histórico aponta para eles.

## Emenda — 2026-12-26 (quem atende edita os formulários de anamnese, versão 2.5)

A anamnese é personalizada pela clínica **e** pelo profissional. A permissão `anamnesis.write` (administrador e profissional) passa a guardar `POST /api/anamneses`, `PATCH /api/anamneses/:id` e `POST /api/anamneses/:id/versions`, que inclui restaurar uma versão. A recepção continua sem escrever.

O restante do catálogo segue em `catalog.write`, só do administrador, inclusive preços e a escolha de quais ofertas exigem o formulário. Como a criação aceita `procedureIds`, informar algum sem `catalog.write` responde 403 e nada é criado.

Desativar ou reativar o formulário também é `catalog.write`: o desativado deixa de ser exigido nos novos acompanhamentos, mesmo de oferta que o vincula. Um `PATCH` que mude `active` sem essa permissão responde 403 e nada é gravado; repetir o valor atual é aceito. As funcionalidades do plano exigidas não mudam.
