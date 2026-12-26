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

- O editor troca a chave da pergunta quando o enunciado muda. Uma pergunta renomeada deixa de ser "a mesma", e os envios anteriores seguem com o alerta que tinham quando foram respondidos.
- Na versão atual, trocar o tipo da pergunta ou renomear uma opção marcada faz a resposta antiga deixar de casar com o alerta.
- A aplicação 2.4 ignora as extensões; os formulários continuam funcionando nela, mas o link público dela entregaria o `x-alert`.
