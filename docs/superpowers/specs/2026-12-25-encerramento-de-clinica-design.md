# Encerramento e apagamento de uma clínica

Aprovado pelo dono em 2026-12-25: carência de **60 dias**; sem a confirmação de recebimento da clínica, **não se apaga** (fica bloqueada e guardada).

## Por que assim
- `deactivateTenant` já bloqueia login, site e links (todos conferem `tenants.active`).
- Só a CLI `manage` da API tem banco, R2 e chave de cifra; o painel não pode ver dado clínico (ADR 0009).
- As chaves do storage são UUID puro, sem dono; os CHECKs proíbem `/` e `:`. O contêiner é somente leitura com `/tmp` em memória, e o ZIP para em 4 GB.
- `applied_documents` e `applied_document_revisions` aceitam DELETE com `app.purging_applied_document`; `applied_anamnesis_notes` barra sempre. Único ciclo de FK: `applied_documents.current_revision_id`.
- Prontuário tem guarda mínima de 20 anos (Lei 13.787/2018, art. 6º), dever da clínica, que é a controladora.

## Decisões
- CLI `manage tenant …`; o painel só recusa desbloquear clínica em encerramento.
- Carência de 60 dias em constante, com a data gravada no encerramento (vale a gravada).
- Pacote em pasta aberta, não ZIP. Storage primeiro, banco depois, numa transação só.
- Gatilhos liberados por variável local da transação. Nunca `session_replication_role` nem `DISABLE TRIGGER`.
- Chaves novas: `<tenantId>_<uuid>` e `user_<userId>_<uuid>`. As antigas continuam válidas.

## Estados e comandos
`ativa → encerrada → exportada → entregue → apagando → apagada`, derivados das datas em `clinic_closures`. Até `entregue` dá para reabrir; de `apagando`, não. Todos recebem `--tenant-id`; os que mudam estado, `--operator <e-mail>` de um `platform_admins` ativo (identifica, não autentica).

- `tenant close --request "…"`: bloqueia, derruba sessões, grava `erase_after`.
- `tenant reopen`: reabre; novo encerramento exige nova exportação.
- `tenant export --out <pasta>`: só encerrada.
- `tenant deliver --reference "…"`: entrega confirmada pela clínica.
- `tenant closure`: estado, datas, contagens e o que falta.
- `tenant erase [--accept-missing-files]`: mostra contagens e pede no terminal o nome da clínica e `APAGAR`.
- `storage orphans [--delete]`: objetos sem referência em nenhuma tabela, com mais de 24 h; apagar pede o nome do bucket.

Clínica sem nenhum paciente dispensa exportação e entrega, não a carência.

Erros: `TENANT_NOT_FOUND`, `OPERATOR_INVALID`, `CLOSURE_EXISTS`, `CLOSURE_REQUIRED`, `TENANT_CLOSING` (desbloqueio pelo painel ou `reactivate-tenant`), `EXPORT_DIR_NOT_EMPTY`, `EXPORT_UNREADABLE_DATA`, `GRACE_PERIOD`, `EXPORT_REQUIRED`, `DELIVERY_REQUIRED`, `EXPORT_HAS_GAPS`, `INTERACTIVE_REQUIRED`, `CONFIRMATION_MISMATCH`, `TABLE_UNCLASSIFIED`, `FK_CYCLE`, `OBJECT_SHARED` (nada é apagado), `STORAGE_INCOMPLETE` (banco intacto, repetir), `ERASE_STARTED`.

## Migration `0063_clinic_closures`
1. `clinic_closures`, **sem FK para `tenants`**: `id`, `tenant_id`, `clinic_name`, `request_reference`, `closed_at`, `closed_by_admin_id`, `erase_after`, `exported_at`, `export_manifest_hash`, `export_counts`, `export_missing_files`, `delivered_at`, `delivery_reference`, `delivered_by_admin_id`, `reopened_at`, `reopened_by_admin_id`, `erase_started_at`, `erased_by_admin_id`, `erased_at`, `erased_counts`. Único em `tenant_id` onde `reopened_at is null`. CHECKs: entregue exige exportada; apagada exige iniciada; iniciada exclui reaberta.
2. `prevent_applied_anamnesis_note_mutation()` permite só DELETE com `current_setting('app.purging_clinic', true) = OLD.tenant_id::text`.
3. `clinic_site_slugs.tenant_id` aceita nulo, com CHECK `tenant_id is not null or published_at is not null`: endereço publicado fica reservado sem dono (ADR 0016).

`when` no journal maior que o da 0062.

## Arquivos
Criar em `apps/api/src`: `clinic-data-map.ts` (`CLINIC_TABLES` com toda tabela que tem `tenant_id`; `readClinicSchema`, `eraseOrder`, `objectKeysOf`, lidos do catálogo), `clinic-closure.ts`, `clinic-export.ts`, `storage-orphans.ts`, `clinic-closure.integration.test.ts`, `clinic-fixtures.ts` (o `seedFull` de `patient-export.integration.test.ts`).

Alterar: schema e migration em `packages/db`; `storage.ts` (`newObjectKey(owner)`, `ownsObjectKey`, `listObjects(prefix?)`) e os pontos que geram chave (`contract-generation`, `contract-authoring`, `clinical`, `catalog`, `scheduling`, `signatures`, `patient-attachments`, `identity-images`, `clinic-site-editor`); `contract-authoring.ts` passa a exigir chave da própria clínica ou a chave atual do rascunho; `patient-export.ts` expõe as entradas por paciente sem mudar o ZIP atual; `admin-commands.ts` (`reactivateTenant` recusa com encerramento aberto) e `apps/admin/server/clinics.ts` (409); `clinic-site-editor.ts` (endereço sem dono é ocupado); `manage.ts`; lista de testes em `apps/api/package.json`; `legal.ts`, `CONTEXT.md`, runbook, ADR 0027 (emenda a retenção do 0025).

## Exportação
```
index.html            lista de pacientes, com links
manifest.json         arquivos, SHA-256 e contagens; escrito por último
pacientes/0001-nome/  resumo.html, dados.json, fotos/, contratos/, anexos/
clinica/              resumo.html, dados.json, modelos DOCX/PDF, logo, fotos do site
```
Uma transação de leitura por paciente e um arquivo por vez na memória; inclui arquivados; teto de 500 MB por arquivo. `clinica/` leva o que a exportação do paciente não cobre (catálogo e versões, equipe, despesas, repasses, oportunidades sem paciente e orçamentos delas, bloqueios, mensagens, Pix, site, auditoria, assinatura do SaaS, assinaturas do representante, revisões com hashes). Campos escolhidos um a um: nunca tokens, hashes de busca, senhas nem chaves de objeto. Campo que não decifra interrompe; arquivo ausente é listado, e com faltas apagar exige `--accept-missing-files`. Sem `manifest.json` a pasta está incompleta. A pasta sai sem cifra: o runbook manda cifrar antes de entregar e apagar a cópia.

## Apagamento
1. Conferir condições, comparar o catálogo com `CLINIC_TABLES`, pedir a confirmação.
2. Gravar `erase_started_at`: daqui não há volta.
3. Storage: chaves das colunas `*object_key` e de `document_cleanup_jobs.object_keys`, o prefixo `<tenantId>_` e as fotos dos usuários que saem. Referenciada por outra clínica: `OBJECT_SHARED`. Lotes de 10; só segue com o prefixo vazio.
4. Banco, uma transação, `lock_timeout` de 5 s: travar `tenants`, conferir `active=false` e o encerramento; definir as variáveis; anular `current_revision_id`; soltar os endereços publicados; um `DELETE … WHERE tenant_id = $1` por tabela, em ordem topológica derivada das FKs (só o ciclo conhecido é ignorado); usuários exclusivos; `tenants`; `erased_at` e contagens.
5. Recibo em JSON, para guardar fora do banco, com quantos objetos sem dono restam no bucket.

Usuário só é apagado sem outro vínculo e sem referência de outra clínica em qualquer FK. FK sem índice: medir com 5 mil pacientes e criar índice só onde o plano mostrar varredura.

## Texto legal
Política: "Quando uma clínica deixa o serviço, o acesso, o site e os links são desativados. Entregamos a ela uma cópia dos dados e, depois de pelo menos 60 dias e da confirmação do recebimento, apagamos os dados e os arquivos do sistema. Cópias de segurança são eliminadas em até [prazo]. Guardamos apenas o registro do encerramento, sem dados de pacientes. A guarda do prontuário pelo prazo legal cabe à clínica." Termos: mesma regra, a volta na carência e o dever de guardar a cópia. O prazo dos backups entra em `LEGAL_COMPANY.backupRetention` como `provisional(...)`.

Runbook: backup restaurado exige refazer o apagamento a partir do recibo; backup verificado antes do primeiro uso; não usar `orphans --delete` sem confirmar que o bucket não é dividido com outro ambiente.

## Aceite
- [ ] A. Todo envio novo gera chave com dono; chave de outra clínica é recusada no rascunho DOCX; objetos antigos abrem.
- [ ] B. Tabela com `tenant_id` fora do mapa falha no teste, e também a sem `tenant_id` com FK para uma classificada. Encerrada: tudo recusa; reaberta: volta. Painel não desbloqueia clínica em encerramento.
- [ ] C. Links de `index.html` abrem sem rede, hashes conferem, nenhum segredo aparece; ZIP por paciente igual.
- [ ] D. Semeada com linha em cada tabela do mapa; depois, zero linhas e zero objetos. Vizinha idêntica (hash por tabela e lista de objetos). Usuário em duas clínicas fica; exclusivo sai. Falha no meio do storage ou da transação: repetir conclui. Antes do prazo, sem entrega ou com confirmação errada, nada muda. Tabela desconhecida recusa antes do storage. Registro final sem dado de paciente. Endereço publicado não é tomado.
- [ ] E. Texto legal, ADR 0027, CONTEXT, runbook, CHANGELOG.
