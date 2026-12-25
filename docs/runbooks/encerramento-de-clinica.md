# Encerrar uma clínica

Para quando a clínica pede para deixar o serviço. A decisão está no [ADR 0027](../adr/0027-encerramento-de-clinica.md). **O apagamento ainda não existe:** depois da entrega, a clínica fica encerrada (bloqueada) e guardada.

## Antes

- Tenha o pedido da clínica por escrito. A referência dele (data e canal, número do chamado) vai no registro. Não escreva ali dado de paciente.
- `--operator` é o e-mail de um administrador da plataforma ativo (`bun run platform-admin list`).
- A clínica precisa saber: o acesso, o site e os links param na hora; há 60 dias para voltar atrás; a guarda do prontuário pelo prazo legal é dela.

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
- Qualquer falha no meio deixa a pasta sem `manifest.json`. Apague e exporte de novo.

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

### Se a clínica voltar

```bash
manage tenant reopen --tenant-id <id> --operator voce@exemplo.com
```

Reabrir desbloqueia a clínica mesmo que ela estivesse bloqueada antes do encerramento; se for o caso, bloqueie de novo pelo painel. Enquanto houver encerramento aberto, o painel e `reactivate-tenant` recusam o desbloqueio.
