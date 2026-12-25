# Encerramento de clínica

- **Status:** Aceito. Na 2.1 estão as chaves com dono, o encerramento, a reabertura, a exportação e a confirmação de entrega. **O apagamento (`tenant erase`, `storage orphans`) ainda não existe.**
- **Data:** 2026-12-25.
- **Emenda:** a retenção do [ADR 0025](0025-arquivar-e-apagar-paciente.md) vale enquanto a clínica usa o serviço. O desenho completo, inclusive o apagamento, está na [spec](../superpowers/specs/2026-12-25-encerramento-de-clinica-design.md).

## Contexto

Uma clínica que deixa o serviço precisa parar de operar, levar os próprios dados e, depois, ter os dados apagados. Havia o bloqueio (`tenants.active`), que já fecha login, site e links públicos, mas nenhum registro do pedido, nenhuma cópia dos dados e nada que impedisse desbloquear. O prontuário tem guarda mínima de 20 anos (Lei 13.787/2018, art. 6º), dever da clínica, que é a controladora: por isso a cópia vem antes de qualquer apagamento.

## Decisão

**O encerramento é da CLI `manage` da API**, o único lugar com banco, storage e chave de cifra. O painel só recusa desbloquear a clínica (ADR 0009: ele não vê dado clínico). Quem muda o estado informa o e-mail de um administrador da plataforma ativo, que identifica o operador e não o autentica: quem roda a CLI já tem acesso a tudo.

**Os estados saem das datas de `clinic_closures`**: ativa, encerrada, exportada, entregue, apagando, apagada. A tabela não tem FK para `tenants`, porque sobrevive à clínica, e não guarda dado de paciente. Há no máximo um encerramento em aberto por clínica; os reabertos ficam como histórico.

- Encerrar bloqueia a clínica, derruba as sessões e grava a data a partir da qual ela pode ser apagada: **60 dias** (vale a data gravada).
- Reabrir libera o acesso, mesmo que a clínica já estivesse bloqueada antes do encerramento, e um novo encerramento pede nova exportação.
- Exportar só vale com a clínica encerrada. Exportar de novo desfaz a confirmação de entrega, que era de outro pacote.
- **Sem a confirmação de recebimento da clínica não se apaga.** Clínica sem nenhum paciente dispensa exportação e entrega, não a carência.

**O pacote é uma pasta aberta**, não um ZIP (o ZIP para em 4 GB e o contêiner é somente leitura). Cada paciente, inclusive o arquivado, sai como o ZIP da exportação do paciente; `clinica/` leva o que essas pastas não cobrem. Os campos são escolhidos um a um: nunca tokens, hashes de busca, senhas nem chaves de objeto. Os resumos SHA-256 dos documentos aplicados saem de propósito, para a clínica conferir os arquivos. Um dado protegido que não abre interrompe a exportação; um arquivo que não está no storage é listado. O `manifest.json` é o último a ser escrito.

**Os arquivos novos têm dono na chave**: `<tenantId>_<uuid>` e, para a foto de usuário, `user_<userId>_<uuid>`. As chaves antigas, só com o UUID, continuam válidas. O rascunho DOCX só aceita chave da própria clínica ou a que ele já tem.

**Toda tabela da clínica está classificada** em `CLINIC_TABLES` (o que o apagamento faz e onde sai na exportação), e um teste que lê o catálogo do PostgreSQL falha quando surge uma sem classificação. A migration 0063 já deixa o banco pronto para o apagamento: a observação da anamnese só pode ser removida na transação que nomeia a clínica (`app.purging_clinic`), e o endereço publicado do site pode ficar sem dono, para continuar reservado (ADR 0016).

## Consequências

- Encerrar derruba as sessões de quem é da clínica. Os links de anamnese, confirmação, orçamento, convite, assinatura e o site deixam de responder enquanto ela está encerrada e voltam com a reabertura, se ainda estiverem na validade.
- A pasta sai **sem cifra**, com dado de saúde: quem opera cifra antes de entregar e apaga a cópia ([runbook](../runbooks/encerramento-de-clinica.md)).
- Fotos de usuários não entram no pacote.
- Clínica sem paciente, mas com interessados no funil, pode ser apagada sem exportação.
- Enquanto o apagamento não existir, a clínica encerrada fica bloqueada e guardada.
