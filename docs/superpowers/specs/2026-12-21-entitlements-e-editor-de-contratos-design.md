# Entitlements por clínica e editor visual de contratos

- **Data:** 2026-12-21
- **Status:** aprovado pelo usuário em conversa; implementação em quatro blocos.

## Intenção

1. Trocar as checagens espalhadas por nome de plano (`effectivePlan === 'pro'`) por **entitlements**: o plano define funcionalidades, e cada clínica pode receber exceções comerciais (liberar ou bloquear uma funcionalidade). Assim é possível criar bônus, testes e vendas avulsas sem deploy.
2. Adicionar um **editor visual DOCX** (Eigenpal, no navegador) à aba de contrato, com um painel de variáveis que insere o placeholder no cursor. O editor é recurso pago (Standard e Pró).

## Fora de escopo

CASL e autorização por usuário, quotas e medição de uso, feature flags, cobrança, licença Pro do Eigenpal (revisões, comentários e PDF), e mudanças no pipeline de PDF e assinatura (ADR 0004/0006).

## Abordagens consideradas

- **Autumn/OpenMeter:** resolve planos e consumo, mas exige outro serviço e não há quota nem cobrança agora. Descartado.
- **Manter `saas_plans.capabilities` (jsonb) e adicionar só exceções:** menor mudança, mas mantém a matriz sem catálogo nem integridade referencial. Descartado.
- **Escolhida:** módulo próprio em PostgreSQL/Drizzle com catálogo de funcionalidades, tabela plano×funcionalidade e exceções por clínica.
- **Editor:** Eigenpal (Apache-2.0, sem servidor). SuperDoc foi descartado por ser AGPL; ONLYOFFICE, por exigir serviço (aposentado pela emenda do ADR 0005).

## Modelo de dados (migration 0043)

- `saas_features(id text pk, name, description, created_at)`: catálogo fixo, definido por migration. O código conhece cada id, e o painel não cria funcionalidades.
- `saas_plan_features(plan_id → saas_plans, feature_id → saas_features, pk(plan_id, feature_id))`: populada a partir de `saas_plans.capabilities`. A coluna jsonb é removida na mesma migration, deixando uma única fonte de verdade.
- Nova funcionalidade `contracts.editor`, adicionada a `standard` e `pro`.
- `clinic_entitlements(id, tenant_id → tenants, feature_id → saas_features, mode 'grant'|'revoke', reason text não vazio, expires_at nulo ou futuro na criação, created_by_admin_id → platform_admins, created_at, updated_at, unique(tenant_id, feature_id))`.
- `platform_admin_audit_log.action` passa a aceitar `plan.features_update`, `clinic.entitlement_set` e `clinic.entitlement_remove`.

## Regra de cálculo

Funcionalidades efetivas = funcionalidades do plano efetivo (regra atual: assinatura não ativa vale Free) ∪ exceções `grant` vigentes − exceções `revoke` vigentes. Uma exceção expirada é ignorada. Clínica bloqueada continua sendo barrada pela regra atual de bloqueio.

A matriz de planos mantém o invariante cumulativo atual: um plano superior inclui tudo do inferior. Edições que o violem são rejeitadas (decisão minha, preservando `validateSaasPlanCapabilities`).

## Backend

- Módulo `apps/api/src/entitlements.ts` com `listEntitlements(tenantId)`, `hasEntitlement(tenantId, feature)` e `requireEntitlement(tenantId, feature)`. Todas as chamadas de `requireClinicCapability`/`clinicHasCapability` migram para ele, sem comparar nomes de plano em regras de negócio.
- O erro 403 `SAAS_CAPABILITY_REQUIRED` é mantido (mesmo código, para não quebrar o front) com mensagem neutra: "Este recurso não está incluído no plano da clínica."
- `GET /api/saas/subscription` passa a devolver `entitlements: string[]`. `GET /api/saas/plans` continua devolvendo `capabilities`, agora derivado da tabela.

## Frontend

- `useEntitlements()` retorna `{ has(feature), isPending }` a partir de `saasSubscriptionQuery`. Enquanto carrega ou em erro, nega o acesso (comportamento atual).
- `<FeatureGate feature fallback>`. Toda comparação de `effectivePlan` usada para liberar recurso migra para `has(...)`. `effectivePlan` continua apenas para exibir o nome do plano.

## Painel administrativo

- **Planos:** além de preço e disponibilidade, uma matriz editável de funcionalidades. Ao salvar, o painel mostra quantas clínicas com aquele plano efetivo serão afetadas e pede confirmação. A operação é auditada com estado anterior e posterior.
- **Clínica:** lista de funcionalidades com origem (plano, liberada ou bloqueada) e ações "Herdar do plano", "Liberar" e "Bloquear", com motivo obrigatório e expiração opcional. Cada ação é auditada.
- O ADR 0009 é emendado: as funcionalidades dos planos deixam de ser fixas por migration; só o catálogo de funcionalidades é.

## Editor visual de contratos

- Dependências em `apps/web`: `@docx-editor.dev/react`, `core`, `fonts` e `i18n` (barra em pt-BR), todas Apache-2.0. Fontes empacotadas, sem Google Fonts nem leitura de fontes locais, para não fazer requisições a terceiros. Componente carregado sob demanda (lazy) para não pesar o bundle principal.
- Com `contracts.editor`: o painel do draft abre o editor com o DOCX atual (bytes buscados pela URL já existente do draft) ou um documento em branco. "Salvar rascunho" serializa com `save()` e reutiliza o fluxo atual de upload e `PUT /draft` (hash, validação de placeholders e armazenamento).
- **Painel de variáveis:** as oito variáveis do registry, agrupadas por contexto e com rótulos em português. O clique insere `{chave}` no cursor (`preventDefault` no mousedown + `exec insertText`). `plan.procedures` insere o bloco `{#plan.procedures}☒ {.}{/plan.procedures}`. Inserir uma variável a marca como permitida e habilita seu contexto como opcional; a obrigatoriedade continua sendo marcada pelo usuário.
- Sem `contracts.editor` (Free): permanece o fluxo atual de importar e baixar DOCX, com aviso do recurso pago.
- **Limite honesto:** o editor roda no navegador, então a API não tem como distinguir um DOCX editado de um importado. A API garante o que tem valor pago: configuração de variáveis, publicação e geração exigem `contracts.generation`, como hoje.

## Validação

- **Unitário:** cálculo de entitlements (plano, grant, revoke, expiração, precedência), invariante cumulativo e montagem do texto inserido para cada variável.
- **Integração (PostgreSQL local):** migration preserva a matriz existente, exceções por clínica com isolamento entre tenants, edição de matriz auditada e rotas da API respeitando grant e revoke.
- **Web:** `FeatureGate`/`useEntitlements`, editor visível só com entitlement, clique em variável chamando a inserção e salvamento reutilizando o upload.

## Decisões deixadas ao implementador

Layout fino das telas, desde que siga os padrões existentes do app e do painel.
