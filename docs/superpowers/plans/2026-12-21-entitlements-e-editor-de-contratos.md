# Entitlements e editor visual de contratos — plano de implementação

> **Para agentes:** use superpowers:subagent-driven-development. Cada tarefa vira um commit local depois de testes e revisão.

**Objetivo:** Liberar funcionalidades por entitlements (plano + exceções por clínica) e adicionar o editor DOCX Eigenpal com painel de variáveis, restrito a `contracts.editor`.

**Arquitetura:** Catálogo `saas_features` + `saas_plan_features` + `clinic_entitlements` em PostgreSQL/Drizzle. Um módulo de cálculo na API (`apps/api/src/entitlements.ts`), reutilizado pelo painel (`apps/admin`) e exposto ao front via `GET /api/saas/subscription`. O front decide com `useEntitlements()`/`<FeatureGate>`. O editor é um componente lazy em `apps/web`.

**Stack:** Bun, Hono, Drizzle, PostgreSQL, React 19, TanStack Query, Vitest, `@docx-editor.dev/{react,core,fonts,i18n}@2.46.0`.

**Spec:** `docs/superpowers/specs/2026-12-21-entitlements-e-editor-de-contratos-design.md`

## Restrições globais

- IDs de plano continuam `free | standard | pro`. O código de erro 403 continua `SAAS_CAPABILITY_REQUIRED`, com a mensagem `Este recurso não está incluído no plano da clínica.`
- Nova funcionalidade `contracts.editor` em `standard` e `pro`.
- Nenhuma regra de negócio ou de interface compara `effectivePlan` para liberar recurso. `effectivePlan` serve só para exibição e para o fluxo comercial (`createSaasPlanRequest`, `changeClinicSubscription`).
- A matriz de planos é cumulativa (`validateSaasPlanCapabilities`).
- Dependências novas: somente as três do Eigenpal, em `apps/web`. Fontes empacotadas, sem Google Fonts e com `localFonts: 'off'`.
- Copy em português do Brasil.

## Pontos de atenção na revisão

1. Uma exceção expirada não pode liberar nem bloquear (`expires_at <= now()`). Teste: `ignores expired grant and revoke`.
2. O `revoke` de uma clínica não pode afetar outra clínica (isolamento). Teste de integração com duas clínicas.
3. A migration precisa preservar exatamente a matriz atual dos três planos e adicionar `contracts.editor`. Teste de integração que compara as listas.
4. Um entitlement pendente ou com erro no front nega o acesso, sem piscar o editor. Teste: `FeatureGate denies while subscription is loading`.
5. Clicar em uma variável sem o cursor no documento não pode lançar erro. A inserção vai para a seleção atual ou é ignorada com toast; a configuração de variáveis não pode ser marcada se a inserção falhar.

---

### Tarefa 1: entitlements no banco e na API

**Arquivos:**
- Criar: `packages/db/drizzle/0043_saas_entitlements.sql`, com entrada `idx 43` em `meta/_journal.json`.
- Modificar: `packages/db/src/relational-schema.ts` (`saasFeatures`, `saasPlanFeatures`, `clinicEntitlements`; remover `saasPlans.capabilities`; ampliar o check de `platformAdminAuditLog.action`).
- Criar: `apps/api/src/entitlements.ts`, `apps/api/src/entitlements.test.ts`, `apps/api/src/entitlements.integration.test.ts` (adicionar à lista de `test:integration` em `apps/api/package.json`).
- Modificar: `apps/api/src/saas-plans.ts` (`SaasCapability` → `SaasFeature`, incluindo `'contracts.editor'`; `listSaasPlans` e `getSaasSubscription` derivam de `saas_plan_features`), `apps/api/src/app.ts` e todo arquivo que chama `requireClinicCapability`/`clinicHasCapability`.

**Interfaces produzidas:**
- `export type SaasFeature = ...` (union atual + `'contracts.editor'`), em `saas-plans.ts`.
- `export function computeEntitlements(planFeatures: readonly string[], overrides: readonly { featureId: string; mode: 'grant' | 'revoke'; expiresAt: Date | null }[], now: Date): string[]`. É pura e devolve o resultado ordenado e sem duplicatas.
- `export async function listEntitlements(tenantId: string, db = getDatabase()): Promise<SaasFeature[]>`
- `export async function hasEntitlement(tenantId: string, feature: SaasFeature): Promise<boolean>`
- `export async function requireEntitlement(tenantId: string, feature: SaasFeature): Promise<void>`: lança `{ status: 403, code: 'SAAS_CAPABILITY_REQUIRED' }`.
- `GET /api/saas/subscription` → acrescenta `entitlements: string[]`.
- `GET /api/saas/plans` → cada plano mantém `capabilities: string[]`, derivado da tabela.

**Migration 0043:** cria as três tabelas, com check de `mode in ('grant','revoke')`, `length(trim(reason)) > 0`, unique `(tenant_id, feature_id)` e índice por `tenant_id`. Insere em `saas_features` todos os ids distintos de `saas_plans.capabilities` mais `contracts.editor`, com nome em português. Copia a matriz com `jsonb_array_elements_text`, adiciona `contracts.editor` a standard e pro, remove a coluna `capabilities` e amplia o check de ações da auditoria com `plan.features_update`, `clinic.entitlement_set` e `clinic.entitlement_remove`.

- [ ] Testes unitários em `entitlements.test.ts`: `returns plan features without overrides`, `grant adds a feature outside the plan`, `revoke removes a plan feature`, `ignores expired grant and revoke`, `deduplicates and sorts`.
- [ ] Rodar `bun test apps/api/src/entitlements.test.ts`: espera-se FAIL.
- [ ] Implementar `computeEntitlements` e as funções de banco, migrar as chamadas e remover `requireClinicCapability`/`clinicHasCapability`.
- [ ] Teste de integração (`entitlements.integration.test.ts`): matriz migrada igual à da 0037 + `contracts.editor` em standard e pro; `revoke` de `contracts.generation` numa clínica Standard faz `POST /api/contracts/:id/publish` responder 403 só nela; `grant` de `events` numa clínica Free libera a rota de eventos; exceção expirada não vale; `/api/saas/subscription` traz `entitlements`.
- [ ] Rodar `bun test` da API (unitários), `bun run --cwd apps/api test:integration` contra PostgreSQL local e o `typecheck` de api, db e admin. Os testes existentes de `saas-*` devem continuar passando.
- [ ] Commit: `feat(saas): entitlements por funcionalidade com exceções por clínica`.

### Tarefa 2: frontend com `useEntitlements`/`FeatureGate`

**Arquivos:**
- Criar: `apps/web/src/lib/entitlements.tsx` (hook + componente) e `apps/web/src/lib/entitlements.test.tsx`.
- Modificar: `apps/web/src/lib/schemas.ts` (`saasSubscriptionSchema.entitlements: z.array(z.string()).default([])`), todos os arquivos listados por `git grep -n "effectivePlan ===" apps/web/src` e os mocks de assinatura dos testes Web (incluir `entitlements` coerentes com o plano).

**Interfaces:**
- Consome: `entitlements` de `/api/saas/subscription` (Tarefa 1).
- Produz: `useEntitlements(): { has: (feature: string) => boolean; isPending: boolean; isError: boolean }` e `<FeatureGate feature={string} fallback?={ReactNode}>`.

- [ ] Testes: `has returns true only for listed entitlements`, `FeatureGate denies while subscription is loading`, `FeatureGate renders fallback without entitlement`.
- [ ] Implementar e substituir cada `effectivePlan === ...` de liberação pelo `has('<feature>')` que a API exige para a mesma ação (ex.: `ContractFormPage` → `contracts.generation`; eventos → `events`; fotos → `patient.session_photos`). A exibição do nome do plano continua usando `effectivePlan`.
- [ ] Rodar `bun run test:web` e o typecheck Web: tudo verde.
- [ ] Commit: `refactor(web): liberar recursos por entitlements`.

### Tarefa 3: painel admin — matriz de planos e exceções por clínica

**Arquivos:**
- Criar: `apps/admin/server/entitlements.ts`.
- Modificar: `apps/admin/server/app.ts`, `apps/admin/server/clinics.ts` (`listPlanCatalog` deriva `capabilities`), `apps/admin/src/App.tsx`, `apps/admin/src/api.ts`, `apps/admin/server/unit.test.ts` e `apps/admin/server/admin.integration.test.ts`.

**Interfaces:**
- Consome: `computeEntitlements`, `listEntitlements` de `@clinicare/api/src/entitlements` e `validateSaasPlanCapabilities` de `@clinicare/api/src/saas-plans`, seguindo o padrão do painel de importar `@clinicare/api/src/...`, sem duplicar regras.
- Rotas produzidas:
  - `GET /api/features` → `{ id, name, description }[]`
  - `GET /api/plans/:id/impact` → `{ clinics: number }` (clínicas com aquele plano efetivo)
  - `PUT /api/plans/:id/features` body `{ features: string[] }` → plano atualizado. Valida ids, regra cumulativa e Free sempre com as funcionalidades básicas atuais; audita `plan.features_update` com `{ before, after }`.
  - `GET /api/clinics/:id/entitlements` → `{ features: { id, name, inPlan, override: { mode, reason, expiresAt } | null, effective }[] }`
  - `PUT /api/clinics/:id/entitlements/:featureId` body `{ mode, reason, expiresAt }` → upsert; audita `clinic.entitlement_set`.
  - `DELETE /api/clinics/:id/entitlements/:featureId` → audita `clinic.entitlement_remove`.
- [ ] Testes de integração: edição que viola a regra cumulativa → 400; edição válida grava a auditoria e muda o `GET /api/saas/subscription` de uma clínica do plano; upsert e remoção de exceção auditados; motivo vazio → 400; `expiresAt` no passado → 400.
- [ ] UI: em Planos, matriz de checkboxes por plano e confirmação "Esta mudança afeta N clínicas". Em Clínica, seção "Funcionalidades" com origem e o seletor Herdar/Liberar/Bloquear, com motivo e expiração. Atualizar o texto "As funcionalidades de cada plano são fixas".
- [ ] Docs: emenda no ADR 0009, novo ADR `0010-entitlements-por-funcionalidade.md` e termos no `CONTEXT.md` ("Funcionalidade contratada", "Exceção de funcionalidade").
- [ ] Rodar os testes unitários e de integração do admin e o typecheck do admin.
- [ ] Commit: `feat(admin): editar funcionalidades dos planos e exceções por clínica`.

### Tarefa 4: editor Eigenpal com painel de variáveis

**Arquivos:**
- Modificar: `apps/web/package.json` e `bun.lock` (`bun add --cwd apps/web @docx-editor.dev/react@2.46.0 @docx-editor.dev/core@2.46.0 @docx-editor.dev/fonts@2.46.0 @docx-editor.dev/i18n@2.46.0`).
- Criar: `apps/web/src/components/contract-editor/ContractDocxEditor.tsx` (lazy), `apps/web/src/components/contract-editor/variables.ts` e `apps/web/src/components/contract-editor/variables.test.ts`.
- Modificar: `apps/web/src/components/ContractFormPage.tsx` e `apps/web/src/lib/queries.ts` (aceitar `Blob`/`File` produzido pelo editor no `useSaveContractDraft`).

**Interfaces:**
- `variables.ts`: `export const CONTRACT_VARIABLES: { key: string; context: 'patient'|'professional'|'clinic'|'application'|'plan'; label: string }[]` (oito itens, rótulos PT-BR); `export function variableSnippet(key: string): string` (`plan.procedures` → `{#plan.procedures}☒ {.}{/plan.procedures}`; o resto → `{key}`); `export function enableVariable(state: { contexts, allowed }, key): { contexts, allowed }` (habilita o contexto como opcional e preserva `required`).
- `ContractDocxEditor` props: `{ source: ArrayBuffer | 'blank'; onReady(api: { insert(text: string): boolean; save(): Promise<ArrayBuffer | null> }): void }`.
- [ ] Testes de `variables.test.ts`: os oito snippets, `enableVariable` sem duplicar e sem alterar contexto obrigatório.
- [ ] Teste Web: com `contracts.editor`, o painel mostra "Editor visual" e "Variáveis" (mock do componente lazy); clicar em "Nome do paciente" chama `insert('{patient.name}')` e marca `patient.name`; sem o entitlement, mostra só importar e baixar.
- [ ] Implementar: buscar os bytes do draft por `fetchContractDraftUrl` + `fetch` (ou `'blank'` sem draft); botões do painel com `onMouseDown={e => e.preventDefault()}`; "Salvar rascunho" faz `save()` e chama `useSaveContractDraft` com o arquivo gerado e a configuração atual; importar DOCX continua disponível.
- [ ] Verificação manual no navegador (dev local): abrir o contrato, inserir duas variáveis, salvar, recarregar e publicar.
- [ ] Rodar `bun run test:web`, o typecheck Web e `bun run build:web` (tamanho do chunk do editor separado).
- [ ] Commit: `feat(web): editor visual de contratos com variáveis`.
