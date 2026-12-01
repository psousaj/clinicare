# Clínicare

Gestão clínica, financeira e de agenda para pequenas clínicas de estética.
Monorepo Bun/Turborepo com React, Astro, Hono e PostgreSQL.

## Mapa

- [Engenharia](docs/agents/engineering.md): leia antes de investigar o código (incluindo pedidos de `/graphify`), alterar limites de módulos, rotas Web ou tarefas Turborepo.
- [Domínio](docs/agents/domain.md): use para nomear conceitos, interpretar regras clínicas ou consultar decisões arquiteturais.
- [Tenancy e acesso](docs/adr/0007-tenancy-compartilhada-cadastro-independente.md): leia antes de alterar autenticação, autorização, onboarding ou isolamento entre clínicas.
- [Persistência](docs/adr/0003-persistencia-postgresql-drizzle-jsonb.md) e [recuperação](docs/migrations/saas-inventory-and-recovery.md): leia antes de alterar dados protegidos, schema ou migrations.
- [Preservação de PDFs](docs/adr/0004-preservacao-incremental-de-pdfs-assinados-externamente.md) e [validação GOV.BR](docs/adr/0006-validacao-externa-govbr.md): leia antes de alterar revisões de documentos ou fluxos de assinatura.
- [Tracker](docs/agents/issue-tracker.md) e [rótulos](docs/agents/triage-labels.md): consulte para trabalhar com issues, PRDs ou triagem.
- [README](README.md): consulte para preparar ambiente local ou operar o app.

## Verificação

Rode `bun --no-env-file run verify` na raiz. Para cobertura, pré-requisitos e verificações adicionais por área, consulte [Verificação](docs/agents/verification.md).

## Regras essenciais

- Use somente dados fictícios neste MVP.

## Fluxo de trabalho

- Ajuste o processo ao risco: corrija tarefas pequenas diretamente, planeje tarefas delimitadas, use uma especificação enxuta para mudanças complexas e obtenha aprovação antes de decisões sensíveis à segurança, irreversíveis ou incompatíveis. Mudanças críticas também exigem auditoria independente, por exemplo: alterar a fronteira de acesso entre clínicas, migrar dados existentes com risco de perda ou mudar as garantias de validação de assinaturas.
- Investigue antes de perguntar. Pergunte só quando a intenção de negócio não puder ser inferida, as interpretações levarem a resultados materialmente distintos ou faltar uma decisão, recurso ou permissão indispensável.
- Passe a verificação e as checagens adicionais pertinentes antes de concluir. Revise padrões e intenção no diff completo contra a base da tarefa, incluindo arquivos novos não rastreados. Achados de revisão continuam sendo trabalho da mesma tarefa: corrija todos os do escopo, rode novamente as checagens afetadas e revise o diff de novo antes do commit; nunca enfraqueça um check para fazê-lo passar.
- Salvo pedido explícito para deixar mudanças pendentes, faça um commit local por bloco verificado. Inclua apenas os arquivos ou trechos do bloco e preserve mudanças alheias.
- Faça push, abra ou faça merge de PR e faça deploy somente se solicitado, ao final do trabalho e após confirmação explícita.
