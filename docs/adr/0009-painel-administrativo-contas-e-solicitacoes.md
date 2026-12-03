# Painel administrativo: contas próprias e solicitações de plano

- **Status:** Aceito.
- **Data:** 2026-12-03.

O painel previsto no ADR 0008 é o app `apps/admin`: um servidor próprio (API e interface) que reutiliza o banco e as regras de assinatura, mas não compartilha processo, rotas nem bundle com `apps/api` e `apps/web`. Por padrão escuta apenas em loopback (`ADMIN_HOST=127.0.0.1`) e deve ser alcançado por túnel privado; a imagem comercial não o inclui.

O administrador da plataforma tem identidade própria (`platform_admins`), separada do Better Auth das clínicas, criada e mantida por comando (`bun run platform-admin`). Não há cadastro, recuperação de senha por e-mail nem papéis: toda conta ativa tem os mesmos poderes. A sessão é um token aleatório guardado só como hash, em cookie `HttpOnly` e `SameSite=Strict`; trocar a senha ou desativar a conta encerra as sessões. Escritas exigem a origem do próprio painel (ou uma listada em `ADMIN_TRUSTED_ORIGINS`) e o login tem limite de tentativas por conta, em memória, suficiente para um processo único. O limite é por conta porque, atrás do túnel, todo acesso chega do mesmo endereço: quem já alcança o painel e conhece o e-mail consegue travar o login daquela conta por até 15 minutos, renováveis a cada janela, risco aceito para um painel privado. A senha nunca é aceita como argumento de comando.

A clínica não ativa plano por conta própria. Na tela de planos ela registra uma **solicitação de plano**, que não muda assinatura nem acesso; o administrador da plataforma aprova (a mudança comercial e o fechamento da solicitação ocorrem na mesma transação) ou recusa. Ele também pode aplicar, pausar e cancelar planos diretamente; cada decisão trava a clínica, de modo que mudanças simultâneas ficam em fila. Toda mudança comercial registra o ator na auditoria: `saas_subscription_events` passa a aceitar um administrador da plataforma como ator, e exatamente um ator por evento.

O painel expõe dados comerciais e de conta das clínicas (nome, administradores, assinatura, solicitações, bloqueio) e nunca dados clínicos de pacientes. Preço, periodicidade e disponibilidade do catálogo são editáveis; as capacidades de cada plano continuam definidas por migration. Tirar um plano do catálogo impede novas concessões, mas não pausar, retomar ou cancelar o plano que a clínica já tem. Edição de catálogo e bloqueio ou desbloqueio de clínica ficam registrados com o ator em `platform_admin_audit_log`.

Não foram implementados: cobrança ou registro de pagamento do SaaS, notificação por e-mail das decisões, provisionamento de clínica e redefinição de senha de clínica pelo painel (seguem por comando).
