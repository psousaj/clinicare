# Mapa de aplicações: ponto inteiro cifrado, mapa substituído de uma vez e versão no atendimento

- **Status:** Aceito.
- **Data:** 2026-12-23.

## Contexto

A 2.0 registra, no atendimento, onde foi aplicado, qual produto e quanto. O editor trabalha com o mapa todo (cria, move, apaga e copia pontos) antes de salvar, e o registro é dado clínico.

## Decisão

**Um ponto por linha, com todo o conteúdo num só valor cifrado.** `attendance_applications` guarda em claro apenas clínica, atendimento, id, ordem, autor e datas. Vista e posição ficam cifradas junto com produto, quantidade, unidade, lote e observação: o lugar do corpo em que se aplicou é dado do atendimento como os outros, e nenhuma consulta filtra ou ordena por ele. Relatório por produto ou região exigirá decifrar na aplicação.

**O mapa é substituído inteiro.** A gravação recebe todos os pontos e a versão lida, numa transação com a mesma trava da edição e do cancelamento do atendimento. `attendances.application_map_version` sobe a cada mudança, inclusive ao esvaziar; versão diferente é 409 (`APPLICATION_MAP_VERSION_CONFLICT`). Ponto mantido conserva autor e data de criação. O id vem do navegador e é chave primária de todo o banco, então não se reaproveita o de outro atendimento ou clínica.

**Regras do atendimento.** Só o atendimento realizado é alterado, sem prazo, por quem tem `clinical`, com as mesmas exigências de plano da edição dele. O cancelado mantém o mapa, só para leitura. Escrever exige também `clinical.application_map` (plano Pró); ler o que já foi registrado, não.

**Quantidade é texto decimal**, até 6 inteiros e 3 casas, somada como inteiro de milésimos. Totais juntam o mesmo nome sem acento, caixa e espaços, e nunca somam unidades diferentes. A regra está em `@clinicare/config/application-map`.

**Produtos são uma lista, não estoque.** `application_products` serve para escolher rápido, com nome único por clínica; o ponto guarda o nome como estava, sem referência à lista.

## Consequências

- Duas pessoas no mesmo atendimento não se mesclam: a segunda recarrega e refaz.
- O editor do web usa as mesmas regras de quantidade, totais e lado da API, em `@clinicare/config/application-map`; no web fica só a aceitação da vírgula decimal.
- A migration `0053` só acrescenta. A versão anterior da aplicação ignora as tabelas e a coluna.
