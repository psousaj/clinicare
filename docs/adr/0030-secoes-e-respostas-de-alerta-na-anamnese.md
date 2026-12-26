# Seções e respostas de alerta na anamnese

- **Status:** Aceito.
- **Data:** 2026-12-26.

## Contexto

As anamneses são uma lista corrida de perguntas, e quem atende precisa reler tudo para achar o que importa antes de um procedimento: gravidez, alergia, anticoagulante. Criar um formulário do zero também afasta quem está começando.

## Decisão

**Seções e alertas são extensões opcionais do JSON Schema do formulário**, sem tabela nem migration:

- na raiz, `x-sections: [{ id, title, description? }]`; no campo, `x-section: <id>`. Campo sem seção é da primeira;
- no campo, `x-alert: { when: [...], label? }` para sim/não, escolha única e múltipla (basta uma das marcadas), ou `{ min, label? }` para a escala.

Criar o formulário ou uma versão confere essas extensões (seção existente, identificadores únicos, valores entre as opções, limites de tamanho). Restaurar uma versão não as confere: ela volta como foi gravada. Formulários antigos continuam válidos, e a validação das respostas não muda.

**Alerta é calculado na leitura**, por `anamnesisAlerts` (`packages/config`), e nada é gravado. Pergunta condicional que não aparece nunca alerta.

**`GET /api/patients/:id/anamnesis-alerts`** considera, de cada formulário (mesmo desativado), o último envio do paciente. Na pergunta que continua com a mesma chave na **versão atual**, vale o alerta atual: marcar hoje sinaliza quem já respondeu, e desmarcar tira o sinal. Na que saiu, vale o alerta da versão respondida. Enunciado, ordem e visibilidade são sempre os do que o paciente respondeu. `formId` é o id da anamnese aplicada.

É dado clínico: exige `clinical`, não vai para cache, e as respostas são abertas só em memória. Como o resto do que é clínico, ler não exige funcionalidade do plano. Uma resposta que não abre interrompe a leitura, para um alerta nunca sumir em silêncio.

**O paciente não sabe o que levanta alerta.** O link público entrega o formulário sem `x-alert`; a leitura dentro da clínica o mantém.

**Modelos prontos** (facial, corporal, laser e depilação, injetáveis) ficam em código, não no banco. A clínica copia e passa a ter um formulário comum: mudar o modelo depois não altera cópias. São ponto de partida, sem diagnóstico nem orientação de conduta, e a descrição de cada um diz que o profissional responsável precisa revisar antes de usar.

## Consequências

- Pergunta já salva mantém a chave quando o enunciado muda (só a nova tira a chave do enunciado): renomeada, continua sendo "a mesma".
- Quando a resposta já não está entre as opções da versão atual (texto de opção corrigido, opção retirada, tipo trocado, escala encurtada), vale para ela o alerta da versão respondida: corrigir "Gravida" para "Grávida" nunca esconde um alerta. Desmarcar o alerta tira o sinal só de quem respondeu uma opção que continua.
- A aplicação 2.4 ignora as extensões; os formulários continuam funcionando nela, mas o link público dela entregaria o `x-alert`.

## Emenda — 2026-12-26 (histórico de mudanças do formulário, versão 2.6)

As versões mostram as perguntas, mas não quem mudou o nome ou a validade, nem quem desativou. Criar, editar, gerar versão, restaurar, desativar e reativar passam a ser gravados em `clinic_audit_log` (alvo `anamnesis`), na mesma transação da mudança, com o usuário da sessão como autor. As ações são `anamnesis.create`, `.update`, `.version`, `.restore`, `.deactivate` e `.reactivate`; restaurar é o pedido de versão com `restoreVersion`.

O detalhe leva só os campos que mudaram (`title`, `description`, `validity`, `questions`) e o número da versão, nunca o texto das perguntas. Salvar sem mudar nada não registra: pedir uma versão igual à atual ainda a cria, como antes, mas fica fora do histórico.

`GET /api/anamneses/:id/history` devolve as 100 mudanças mais novas e exige `anamnesis.write` (administrador e profissional). Como é só leitura, não exige o recurso do plano. Sem migration: o que mudou antes da 2.6 não tem registro. A exportação da clínica leva essas linhas como as demais da auditoria.
