# Encerramento de clínica

- **Status:** Aceito. Na 2.1 estão as chaves com dono, o encerramento, a reabertura, a exportação, a confirmação de entrega, o apagamento e a limpeza de órfãos do storage.
- **Data:** 2026-12-25.
- **Emenda:** a retenção do [ADR 0025](0025-arquivar-e-apagar-paciente.md) vale enquanto a clínica usa o serviço. O desenho completo está na [spec](../superpowers/specs/2026-12-25-encerramento-de-clinica-design.md).

## Contexto

Uma clínica que deixa o serviço precisa parar de operar, levar os próprios dados e, depois, ter os dados apagados. Havia o bloqueio (`tenants.active`), que já fecha login, site e links públicos, mas nenhum registro do pedido, nenhuma cópia dos dados e nada que impedisse desbloquear. O prontuário tem guarda mínima de 20 anos (Lei 13.787/2018, art. 6º), dever da clínica, que é a controladora: por isso a cópia vem antes de qualquer apagamento.

## Decisão

**O encerramento é da CLI `manage` da API**, o único lugar com banco, storage e chave de cifra. O painel só recusa desbloquear a clínica (ADR 0009: ele não vê dado clínico). Quem muda o estado informa o e-mail de um administrador da plataforma ativo, que identifica o operador e não o autentica: quem roda a CLI já tem acesso a tudo.

**Os estados saem das datas de `clinic_closures`**: ativa, encerrada, exportada, entregue, apagando, apagada. A tabela não tem FK para `tenants`, porque sobrevive à clínica, e não guarda dado de paciente. Há no máximo um encerramento em aberto por clínica; os reabertos ficam como histórico.

- Encerrar bloqueia a clínica, derruba as sessões e grava a data a partir da qual ela pode ser apagada: **60 dias** (vale a data gravada).
- Reabrir libera o acesso, mesmo que a clínica já estivesse bloqueada antes do encerramento, e um novo encerramento pede nova exportação.
- Exportar só vale com a clínica encerrada **e bloqueada** (`CLINIC_ACTIVE`), conferido no começo e ao registrar. Exportar de novo desfaz a confirmação de entrega, que era de outro pacote. Um desbloqueio por fora, desfeito depois da exportação, não deixa rastro: o apagamento não o percebe.
- **Sem a confirmação de recebimento da clínica não se apaga.** Só dispensa exportação e entrega a clínica sem nenhum paciente **e** sem nenhuma oportunidade no funil; a carência vale para todas.

**O pacote é uma pasta aberta**, não um ZIP (o ZIP para em 4 GB e o contêiner é somente leitura). Cada paciente, inclusive o arquivado, sai como o ZIP da exportação do paciente; `clinica/` leva o que essas pastas não cobrem. Os campos são escolhidos um a um: nunca tokens, hashes de busca, senhas nem chaves de objeto. Os resumos SHA-256 dos documentos aplicados saem de propósito, para a clínica conferir os arquivos. Um dado protegido que não abre interrompe a exportação; um arquivo que não está no storage é listado; um paciente que some no meio interrompe. Todo documento de um contrato vai como arquivo, inclusive quando linhas anteriores à 0011 repetem o contrato; revisões intermediárias, devoluções do GOV.BR não aceitas, prévias e imagens de assinatura ficam só como registro. O `manifest.json` é o último a ser escrito.

**Os arquivos novos ficam em pastas, por dono e tipo.** A chave é o caminho no bucket:

| Caminho | Tipos |
| --- | --- |
| `clinicas/<tenantId>/clinica/<tipo>/<uuid>` | `logo`, `site`, `modelos-de-contrato` |
| `clinicas/<tenantId>/pacientes/<patientId>/<tipo>/<uuid>` | `contratos` (DOCX, PDF e cópia original do contrato aplicado), `contratos-assinados` (prévia e candidata que viram revisão, e devolução do GOV.BR), `assinaturas` (imagem do traço), `fotos-de-atendimento`, `anexos` |
| `usuarios/<userId>/foto/<uuid>` | `foto` |

- No caminho só entram IDs, nunca nome, CPF ou telefone: a chave aparece em URL assinada e em log.
- Os tipos são uma união fechada no código (`apps/api/src/storage.ts`): não compila chave sem tipo, nem chave de paciente sem o paciente.
- O banco aceita o mesmo formato pela função `is_object_key` (migration 0064, só troca CHECKs).
- As chaves da 2.0, só com o UUID, continuam sendo lidas, exportadas, limpas e apagadas. **Elas não foram movidas**: documentos assinados têm gatilhos de imutabilidade, e mover é uma decisão à parte.
- O rascunho DOCX só aceita chave da pasta `modelos-de-contrato` da própria clínica, ou a que ele já tem.
- Nos envios em duas etapas sem prazo (rascunho DOCX e foto de atendimento), o objeto enviado há mais de 23 horas, uma antes do corte da limpeza de órfãos, é recusado com o pedido de enviar de novo.

**`manage storage list [--tenant <id>]`** mostra cada objeto do bucket com tipo, clínica, paciente ou usuário, data, tamanho e chave. Tipo e dono vêm da coluna que cita o objeto; se nada cita, vêm do caminho, e ele sai como `não citado`. Um objeto antigo sem citação não tem dono conhecido e só aparece sem `--tenant`. Só lê, e não baixa conteúdo. Coluna `*object_key` nova precisa entrar em `LISTED_COLUMNS` (`storage-list.ts`): há um teste para isso, e a listagem para sem ela.

**Toda tabela da clínica está classificada** em `CLINIC_TABLES` (o que o apagamento faz e onde sai na exportação), e um teste que lê o catálogo do PostgreSQL falha quando surge uma sem classificação. A migration 0063 já deixa o banco pronto para o apagamento: a observação da anamnese só pode ser removida na transação que nomeia a clínica (`app.purging_clinic`), e o endereço publicado do site pode ficar sem dono, para continuar reservado (ADR 0016).

**O apagamento (`manage tenant erase`) só roda com uma pessoa no terminal**, que digita o nome da clínica e `APAGAR`. Não há opção nem variável que substitua isso. Antes de perguntar, ele confere as condições, a classificação das tabelas, os ciclos de FK e se algum arquivo dela é citado fora dela; confere tudo de novo ao marcar o início e mais uma vez dentro da transação que apaga. Uma trava por clínica impede dois ao mesmo tempo.

- **Daqui não há volta.** Gravada `erase_started_at`, a clínica não reabre. Se o storage ou o banco falhar, o banco continua inteiro e repetir o comando, com nova confirmação, conclui.
- **Storage da clínica primeiro, banco depois, numa transação só.** Ao contrário, uma falha no storage deixaria arquivos que nada mais cita.
- **Os arquivos das contas saem depois do banco**, pela lista de contas que a transação final decidiu: uma conta que ganhou outro vínculo no meio fica com a foto. O que o storage não apagar vai no recibo, para a limpeza de órfãos.
- **Nada de desligar gatilhos.** A transação nomeia a clínica (`app.purging_clinic`), e o PostgreSQL continua conferindo cada chave estrangeira.
- **Contas**: sai a conta que só existe para esta clínica. Fica a que tem outro vínculo ou é citada por outra clínica em alguma chave estrangeira para `user`, lidas do catálogo. O administrador da plataforma é outra tabela de login e não segura a conta da clínica com o mesmo e-mail.
- **O que sobra**: o registro do encerramento (nome da clínica, referências digitadas pelo operador, datas, resumo do manifesto e contagens), o endereço publicado do site, sem dono, e o que estiver em cópia de segurança até ela vencer. A trilha da plataforma sobre a clínica também é apagada.
- O recibo sai em JSON no terminal, antes da varredura do bucket inteiro, e não é guardado em outro lugar além de `clinic_closures`.

**Órfãos (`manage storage orphans`)**: sem `--delete`, só lista. É órfão o objeto com mais de 24 horas, em um formato de chave que o sistema gera, cujo UUID final não aparece em nenhuma coluna de texto ou JSON do banco (os IDs de clínica e paciente no caminho não contam). Apagar pede o nome do bucket e relê as referências antes de cada lote; se há órfãos e nada do bucket é citado, recusa, porque o banco provavelmente é outro.

## Consequências

- Encerrar derruba as sessões de quem é da clínica. Os links de anamnese, confirmação, orçamento, convite, assinatura e o site deixam de responder enquanto ela está encerrada e voltam com a reabertura, se ainda estiverem na validade.
- A pasta sai **sem cifra**, com dado de saúde: quem opera cifra antes de entregar e apaga a cópia ([runbook](../runbooks/encerramento-de-clinica.md)).
- Fotos de usuários não entram no pacote.
- Sem a confirmação de entrega, a clínica fica encerrada, bloqueada e guardada, sem prazo.
- O bucket não pode ser dividido com outro ambiente: para este banco, os arquivos do outro são órfãos.
- Restaurar uma cópia de segurança traz de volta o que foi apagado: o apagamento tem de ser refeito a partir do recibo.
