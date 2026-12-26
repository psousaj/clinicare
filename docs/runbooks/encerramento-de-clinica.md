# Encerrar uma clínica

Para quando a clínica pede para deixar o serviço. A decisão está no [ADR 0027](../adr/0027-encerramento-de-clinica.md). A ordem é: encerrar, exportar, entregar, esperar os 60 dias e apagar. **Sem a confirmação de recebimento da clínica não se apaga:** ela fica encerrada (bloqueada) e guardada. A única exceção é a clínica sem nenhum paciente e sem nenhuma oportunidade no funil, que não tem cópia a entregar.

## Antes do primeiro apagamento de verdade

- [ ] O backup do banco foi **restaurado com sucesso** em outro banco ([runbook de recuperação](../migrations/saas-inventory-and-recovery.md)). Backup que nunca foi restaurado não conta.
- [ ] As chaves de cifra estão guardadas fora do servidor.
- [ ] O prazo real de retenção dos backups é o que está em `LEGAL_COMPANY.backupRetention`, e é **menor que os 60 dias** da carência.
- [ ] O bucket deste ambiente não é usado por nenhum outro (homologação, desenvolvimento, outra instalação).

## Antes

- Tenha o pedido da clínica por escrito. A referência dele (data e canal, número do chamado) vai no registro. Não escreva ali dado de paciente.
- `--operator` é o e-mail de um administrador da plataforma ativo (`bun run platform-admin list`).
- `close` e `erase` desconectam e apagam o WhatsApp conectado da clínica (ADR 0028). Se o WuzAPI não responder, o comando para com `WHATSAPP_UNAVAILABLE` sem encerrar nem apagar nada: rode onde `WHATSAPP_API_URL` e `WHATSAPP_ADMIN_TOKEN` estão definidas, com o serviço `whatsapp` no ar.
- Depois de um rollback para a 2.2, encerrar uma clínica **não** encerra a sessão dela no WhatsApp. Desconecte antes: em Configurações > WhatsApp, ainda na 2.3, ou no celular da clínica, em Aparelhos conectados.
- A clínica precisa saber: o acesso, o site e os links param na hora; há pelo menos 60 dias para voltar atrás; a guarda do prontuário pelo prazo legal é dela.

## Passos

```bash
manage tenant list                       # o id da clínica
manage tenant closure --tenant-id <id>   # estado atual, sem mudar nada
manage tenant close --tenant-id <id> --request "e-mail de 2026-12-24" --operator voce@exemplo.com
```

### Exportar

O contêiner é somente leitura e o `/tmp` fica em memória: monte um volume em que o usuário 10001 grave.

```bash
sudo install -d -o 10001 -g 10001 -m 700 /srv/clinicare-export
docker compose run --rm -v /srv/clinicare-export:/export app \
  manage tenant export --tenant-id <id> --out /export/<pasta-vazia> --operator voce@exemplo.com
```

O espaço necessário é o de todos os arquivos da clínica no storage. A resposta traz `missingFiles`; se for maior que zero, veja `manifest.json` e os `arquivos-nao-incluidos.txt`, resolva no storage e exporte de novo para outra pasta.

- `EXPORT_UNREADABLE_DATA`: um dado protegido não abriu. O log `patient_export.unreadable_field` ou `clinic_export.unreadable_field` diz a tabela e o registro. Confira as chaves de cifra. A pasta incompleta (sem `manifest.json`) deve ser apagada.
- `EXPORT_CHANGED`: um paciente deixou de existir durante a exportação. Apague a pasta e exporte de novo.
- `CLINIC_ACTIVE`: a clínica está desbloqueada, e o que ela gravar depois da cópia não está no pacote. Bloqueie (no painel, “Bloquear clínica”), exporte numa pasta vazia e entregue de novo. Se a resposta veio no fim, a pasta até tem `manifest.json`, mas não foi registrada: apague.
- Qualquer outra falha no meio deixa a pasta sem `manifest.json`. Apague e exporte de novo.

Os documentos de contrato vão como arquivo no original e na versão assinada mais recente (inclusive os de todos os documentos de um contrato antigo que tenha mais de um). Revisões intermediárias, devoluções do GOV.BR não aceitas, prévias e imagens de assinatura não vão como arquivo, só os registros.

### Entregar

A pasta sai **sem cifra** e tem dado de saúde. Cifre antes de ela sair da máquina e mande a senha por outro canal.

```bash
sudo tar -C /srv/clinicare-export/<pasta> -cf - . | gpg --symmetric --cipher-algo AES256 -o <clinica>.tar.gpg
```

Depois que a clínica confirmar que recebeu **e abriu** o pacote:

```bash
manage tenant deliver --tenant-id <id> --reference "confirmação por e-mail em 2026-12-28" --operator voce@exemplo.com
sudo rm -rf /srv/clinicare-export/<pasta>
rm <clinica>.tar.gpg
```

Exportar de novo desfaz essa confirmação.

**Se a clínica foi desbloqueada por fora (direto no banco) depois da exportação e bloqueada de novo, o apagamento não tem como saber**: o que ela gravou nesse intervalo seria apagado sem nunca ter sido entregue. Se houver essa suspeita, exporte e entregue de novo antes de apagar.

Clínica sem nenhum paciente e sem nenhuma oportunidade no funil dispensa exportar e entregar, não a carência.

### Se a clínica voltar

```bash
manage tenant reopen --tenant-id <id> --operator voce@exemplo.com
```

Reabrir desbloqueia a clínica mesmo que ela estivesse bloqueada antes do encerramento; se for o caso, bloqueie de novo pelo painel. Enquanto houver encerramento aberto, o painel e `reactivate-tenant` recusam o desbloqueio.

Só dá para voltar até o apagamento começar.

## Apagar

**Não tem volta.** Antes, confira:

```bash
manage tenant closure --tenant-id <id>   # "pending": [] quer dizer que dá para apagar
```

Confirme também que ninguém pediu para voltar. Então, **num terminal interativo**, dentro do container em execução:

```bash
script -qc 'docker compose exec app manage tenant erase --tenant-id <id> --operator voce@exemplo.com' recibo-<id>.log
```

`script` (do util-linux) guarda o que apareceu na tela sem tirar o terminal do comando. O comando mostra o que vai apagar e pede o **nome da clínica**, exatamente como está, e a palavra **`APAGAR`**. Não há opção para pular as perguntas; sem terminal, ele responde `INTERACTIVE_REQUIRED`.

Apagado o banco, sai uma linha JSON, o **recibo**. Guarde-o fora do banco e do servidor: é com ele que se refaz o apagamento depois de restaurar um backup. Ele não tem dado de paciente. Depois vem uma segunda linha, com a varredura do bucket inteiro, que pode demorar; interromper ali não perde o recibo.

- `leftoverAccountObjects`: chaves de arquivos de contas apagadas que o storage não apagou. Nada mais os cita: rode `manage storage orphans` (abaixo), que leva os que têm mais de 24 h. Se o comando morrer entre o banco e o recibo, eles também ficam para essa limpeza.
- `leftoverUnderPrefix` maior que zero: um envio iniciado antes do encerramento chegou depois. Depois de 24 h, rode `manage storage orphans` (abaixo).
- `unreferencedObjectsInBucket`, na segunda linha: objetos sem dono no bucket inteiro, de qualquer origem. Também são assunto de `storage orphans`.

### Quando o comando recusa

| Resposta | O que fazer |
| --- | --- |
| `CLOSURE_REQUIRED` | Não há encerramento em aberto (foi reaberta?). |
| `GRACE_PERIOD` | Espere a data de `eraseAfter`. |
| `EXPORT_REQUIRED`, `DELIVERY_REQUIRED` | Exporte e registre a entrega. |
| `EXPORT_HAS_GAPS` | Arquivos faltaram na exportação. Tente recuperá-los e exporte de novo; só use `--accept-missing-files` se eles não existem mais e a clínica foi avisada. |
| `CLINIC_ACTIVE` | A clínica foi desbloqueada por fora. Descubra por quê; depois bloqueie, **exporte e entregue de novo**. Se o apagamento já tinha começado (`apagando`), não dá mais para exportar: bloqueie e repita o comando. |
| `WHATSAPP_UNAVAILABLE` | O WhatsApp conectado não pôde ser desconectado. Suba o serviço `whatsapp` (ou defina as variáveis) e repita. Nada foi apagado. |
| `CONFIRMATION_MISMATCH` | O nome ou a palavra não conferem. Nada mudou. |
| `OBJECT_SHARED` | Um arquivo dela é citado por outra clínica ou conta. Nada mudou. Corrija a referência; a mensagem diz a tabela e a coluna. |
| `TABLE_UNCLASSIFIED`, `FK_CYCLE` | O banco ganhou algo que o apagador não conhece. Não contorne: é correção de código. |
| `ERASE_RUNNING` | Há outro apagamento desta clínica em andamento. |
| `STORAGE_INCOMPLETE` | O storage falhou. O banco está intacto: repita o comando. |

Depois de `STORAGE_INCOMPLETE`, ou de qualquer falha depois das perguntas, a clínica fica em `apagando`: não reabre, parte dos arquivos já pode ter saído, e **repetir o comando** (com nova confirmação, e de novo com `--accept-missing-files` se for o caso) termina o serviço. Um erro de trava do banco (`lock timeout`) também se resolve repetindo.

## Depois de restaurar um backup

A cópia traz de volta o que foi apagado depois dela. Antes de reabrir o sistema ao público:

1. Junte os recibos com `erasedAt` posterior à data da cópia.
2. Para cada um, `manage tenant closure --tenant-id <id>`. Como os backups duram menos que a carência, a cópia já traz o encerramento, com `eraseAfter` no passado.
3. Se a cópia for anterior à exportação ou à entrega, registre-as de novo. Os arquivos já não existem, então a exportação lista faltas: use a mesma referência do recibo em `deliver` e apague com `--accept-missing-files`.
4. Rode `tenant erase` de novo e guarde o novo recibo junto do antigo.

Até refazer isso, **não rode `storage orphans --delete`**: o banco restaurado não conhece os arquivos enviados depois da cópia, e eles pareceriam órfãos.

## Ver o que há no bucket

```bash
manage storage list                  # tudo
manage storage list --tenant <id>    # só de uma clínica
```

Uma linha por objeto: tipo, clínica, paciente ou usuário, data, tamanho e chave. Só lê. **A saída tem nome de paciente**: não cole em chamado nem em log.

- `não citado`: nenhuma coluna `*object_key` aponta para o objeto. Não quer dizer que pode apagar: quem decide isso é `storage orphans`, que também olha dentro dos JSON e a idade do arquivo.
- `na fila de limpeza`: só a fila cita; o objeto vai ser apagado por ela.
- Com `--tenant` ficam de fora as fotos de perfil (são da pessoa) e os arquivos antigos que nada cita (não se sabe de quem são).

## Arquivos órfãos

Objetos do bucket que nada no banco cita: envios abandonados e sobras.

```bash
manage storage orphans                      # só lista
docker compose exec app manage storage orphans --delete   # pede o nome do bucket
```

- **O bucket não pode ser dividido com outro ambiente**: para este banco, os arquivos do outro são órfãos e seriam apagados.
- Só entram objetos com mais de 24 horas e em um formato de chave que o sistema gera. `unrecognized` conta os outros, que ficam.
- `NO_REFERENCED_OBJECTS`: há órfãos e nenhum objeto do bucket é citado pelo banco, sinal de banco errado (ou vazio). `--delete` não apaga nada.
- Leia a lista antes de apagar. Se o número for muito maior do que o esperado, pare: o comando pode estar apontando para o banco ou o bucket errado.

## Pendências fora do sistema

- A pasta exportada e o arquivo cifrado: apagados depois da entrega (acima).
- Backups: vencem no prazo declarado. Se houver cópia manual fora do ciclo (antes de uma atualização, por exemplo), apague-a no mesmo prazo.
- Registros de log e e-mails já enviados seguem a retenção dos provedores.
