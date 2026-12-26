# Consentimento e identificação nos formulários públicos

- **Status:** Aceito. Entregue na 2.1 na API; as telas e os textos revisados vêm depois.
- **Data:** 2026-12-24.

## Contexto

Os formulários que o paciente preenche sem conta (anamnese por link, confirmação de presença, interesse no site da clínica) coletavam dados sem política de privacidade, sem termos e sem registro do que foi autorizado. A anamnese gravava rascunho, com dado de saúde, assim que o paciente pedia.

## Decisão

**Os textos e a versão vigente ficam num só lugar**, `packages/config/src/legal.ts`, lido pelo web, pela API e pelo site. Texto publicado que muda ganha versão nova; as antigas continuam na lista.

**Sem consentimento, nada é gravado.** Rascunho e envio da anamnese e a confirmação pedem `consent: true` e uma `consentVersion` publicada: 400 `CONSENT_REQUIRED` ou `CONSENT_VERSION_UNKNOWN`. O formulário do site pede o mesmo, sem JavaScript: caixa desmarcada e a versão num campo oculto. O aceite de orçamento usará o mesmo conferidor (`requireConsent`). O que a equipe responde dentro da clínica não muda.

**O registro entra na mesma transação do dado que autoriza**, em `public_consents`: contexto, versão, hora e exatamente uma referência (oportunidade, anamnese aplicada ou agendamento), garantida no banco. Não guarda IP nem navegador. A anamnese guarda um aceite por versão, e não um por rascunho. O aceite de orçamento fica no próprio orçamento.

**A clínica se identifica pelo cadastro dela.** A Clínicare é a operadora e a clínica, a controladora. A política que os formulários apontam é `/privacidade?clinica=<id ou endereço do site>`, montada com `privacyPolicy(identificação)`. `GET /public/clinics/:clinic/identification` entrega só nome, CNPJ, endereço e telefone, e só o que foi preenchido, com limite por IP. O id da clínica passa a aparecer nesse endereço; ele não autoriza nada, porque toda rota autenticada confere a sessão e o vínculo.

**Dados da Clínicare são provisórios e rotulados** (`[PROVISÓRIO]`) até o dono informar, e os textos precisam de revisão jurídica. As duas pendências foram resolvidas em 2026-12-25, antes da publicação da 2.1. `legal.test.ts` confere que nada falta, e `bun run legal:check` (em `packages/config`) falha enquanto houver algo.

**`/public/anamnesis/*` ganhou limite por IP** (60 por minuto), como a confirmação já tinha.

**Consentimento não impede apagar o paciente** e entra na exportação dos dados dele. Apagar remove as linhas antes do registro que referenciam: não há `ON DELETE CASCADE`.

## Consequências

- **Quebra as telas antigas:** anamnese por link e confirmação respondem 400 até o web enviar os dois campos. API e web saem juntos.
- O registro prova que a caixa foi marcada com aquele texto vigente, não quem a marcou.
- A política nomeia a clínica com o cadastro atual, não com o da hora do aceite.

## Fora

Aviso de cookies, central de preferências, política própria por clínica.
