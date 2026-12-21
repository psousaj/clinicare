# Entitlements por funcionalidade com exceções por clínica

- **Status:** Aceito.
- **Data:** 2026-12-21.

## Contexto

As permissões comerciais eram decididas pelo nome do plano (`effectivePlan === 'pro'`) e pela coluna jsonb `saas_plans.capabilities`, fixa por migration. Isso impedia bônus, testes e vendas avulsas sem deploy, e deixava as regras espalhadas pelo código. Cobrança, quotas e medição de uso continuam fora de escopo.

## Decisão

- **Tabelas.** `saas_features` é o catálogo fixo, criado por migration; o código conhece cada id e o painel não cria funcionalidades. `saas_plan_features(plan_id, feature_id)` guarda a matriz e substitui a coluna `capabilities`, que foi removida: há uma única fonte de verdade. `clinic_entitlements` guarda as exceções por clínica, no máximo uma por funcionalidade, com `mode` (`grant` ou `revoke`), motivo obrigatório, expiração opcional e o administrador da plataforma que a definiu.
- **Regra de cálculo.** Funcionalidades efetivas = funcionalidades do plano efetivo ∪ exceções `grant` vigentes − exceções `revoke` vigentes. O plano efetivo segue a regra de assinatura já existente (assinatura não ativa vale Free). A regra é uma função pura (`computeEntitlements`), e o acesso é decidido por funcionalidade (`hasEntitlement`, `requireEntitlement`), não por nome de plano.
- **Bloquear vence liberar.** Se uma funcionalidade tem `revoke` vigente, ela fica inativa mesmo que o plano a inclua. Há no máximo uma exceção por clínica e funcionalidade, então a precedência só importa entre o plano e a exceção.
- **Expiração.** Exceção com `expires_at` igual ou anterior ao instante atual é ignorada no cálculo, sem job de limpeza; ela continua visível no painel como expirada. Ao criar ou alterar, a expiração precisa estar no futuro.
- **Invariante cumulativo.** A matriz mantém a regra de que um plano superior inclui tudo do inferior (`validateSaasPlanCapabilities`). O painel recusa edições que a violem e impede o Free de perder funcionalidades que já oferece. Por isso, incluir uma funcionalidade no Free é, pelo painel, irreversível; o painel avisa antes de salvar. Exceções por clínica não participam dessa regra: elas são comerciais e pontuais.
- **`effectivePlan` só para exibição e fluxo comercial.** O nome do plano efetivo serve ao que se mostra e às solicitações e mudanças de plano; liberar ou bloquear recurso consulta `entitlements`, devolvido por `GET /api/saas/subscription`. O erro 403 `SAAS_CAPABILITY_REQUIRED` foi mantido, com mensagem neutra.
- **Auditoria.** Editar a matriz grava `plan.features_update` com `{ before, after }`; criar ou alterar uma exceção grava `clinic.entitlement_set` e removê-la grava `clinic.entitlement_remove`, ambos com `{ featureId, before, after }`. Cada escrita e seu registro valem numa mesma transação, e repetir exatamente o mesmo estado não gera registro.

## Consequências

- Bônus, testes e vendas avulsas viram uma exceção na página da clínica, com motivo e prazo, sem deploy. Mudar o conteúdo de um plano é uma edição auditada que vale na hora para todas as clínicas dele; por isso o painel pede confirmação com o número de clínicas afetadas.
- Uma funcionalidade nova exige migration (catálogo) e código que a consulte; só depois ela aparece na matriz.
- Exceções não têm histórico próprio além do registro de auditoria: a linha em `clinic_entitlements` guarda só o estado atual.
- Edição de matriz e exceções são serializadas por trava de linha (planos e clínica), então duas operações simultâneas ficam em fila.
- Não há quotas, cobrança nem autorização por usuário. O editor visual de contratos (`contracts.editor`) é a primeira funcionalidade paga criada sobre este modelo.
