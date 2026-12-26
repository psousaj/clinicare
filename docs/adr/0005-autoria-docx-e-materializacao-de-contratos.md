# 0005. Autoria DOCX com ONLYOFFICE e Materialização Paramétrica de Contratos

- **Status:** accepted
- **Data:** 2026-10-05

## Contexto

Contratos importados de fontes externas (Word, LibreOffice, Google Docs) utilizam o formato DOCX com tabelas, cabeçalhos, rodapés e paginação complexa. Motores baseados em HTML/Rich Text perdem fidelidade ao converter DOCX arbitrário. Por outro lado, o pipeline de assinatura da aplicação (ADR 0004) exige PDFs com revisões incrementais estritamente imutáveis que preservem assinaturas externas GOV.BR/PAdES.

Havia a necessidade de suportar edição no padrão Office, placeholders paramétricos (`{patient.name}`, etc.), coleções de procedimentos e dados de profissionais habilitados sem corromper as revisões de assinatura nem acoplar o Document Server ao domínio central.

## Decisão

1. **Separação de Fronteira:** 
   - **DOCX é o formato exclusivo de autoria** no Contrato Modelo (catálogo). O editor ONLYOFFICE Docs Community Edition roda como serviço desacoplado via Docker e opera apenas sobre o `ContractDraft`.
   - **PDF é o formato exclusivo de execução e assinatura**. Uma vez gerado o `R0` do contrato aplicado, o documento pertence unicamente ao pipeline de revisões incrementais do `@libpdf/core`. O ONLYOFFICE nunca toca em contratos aplicados ou revisões assinadas.

2. **Imutabilidade e Ciclo de Vida:**
   - O `ContractDraft` é mutável.
   - A `ContractVersion` publicada é estritamente imutável (contém a fonte DOCX congelada, snapshot de contextos habilitados e placeholders permitidos/obrigatórios). Publicar não gera PDF final por paciente se houver placeholders dependentes de aplicação.
   - O plano no catálogo (`PlanVersion`) referencia apenas os contratos modelo exigidos, não uma versão fixa.

3. **Materialização no Acompanhamento:**
   - Apenas acompanhamentos de **Planos** materializam contratos no MVP.
   - No início do acompanhamento, as versões publicadas correntes são resolvidas atomicamente com locking determinístico.
   - O backend compila os dados com `Docxtemplater` e `pizzip`, gerando um `materialized.docx` imutável por contrato aplicado, que é convertido via ONLYOFFICE para `R0.pdf`.
   - O contexto materializado (incluindo CPF, data de nascimento e registro profissional) é persistido como snapshot cifrado na tabela do contrato aplicado.
   - Uma data civil única e opcional (`application.date`) é compartilhada pelo acompanhamento. Procedimentos do plano são injetados como array de strings (`plan.procedures`) representados textualmente (`☒`).
   - A entidade `Professional` vincula-se 1:1 opcionalmente à conta do usuário autenticado no tenant; seus dados são congelados no snapshot.

## Consequências

- O ONLYOFFICE é mantido puramente como utilitário de conversão e autoria, sem acesso a regras de negócio ou banco de dados.
- Retries de falha de geração são idempotentes por contrato aplicado e nunca sobrescrevem um `R0` já existente.
- Acompanhamento cancelado durante a geração descarta a promoção para assinatura e preserva artefatos como histórico.
- Contratos aplicados nunca voltam ao editor DOCX. Correções de texto exigem nova publicação no modelo e substituição explícita dos contratos do acompanhamento.

## Emenda — 2026-10-07 (Issue #32: LibreOffice headless sob demanda, ONLYOFFICE aposentado)

Substitui as referências a ONLYOFFICE acima; o restante do ADR permanece válido.

- **Autoria oficial:** Word desktop ou LibreOffice Writer. O profissional edita o `.docx` localmente e o importa no dashboard apenas para posicionar placeholders (`{patient.name}` etc.) e publicar a versão. Não há editor DOCX embarcado no sistema.
- **Conversão `materialized.docx` → `R0.pdf`:** LibreOffice headless (`soffice`) invocado sob demanda pelo backend via argv (sem shell), com perfil `UserInstallation` e diretório de job isolados por conversão (paralelismo sem lock), timeout com kill e cleanup em `finally`. A imagem de runtime instala `libreoffice-writer --no-install-recommends` + `fonts-crosextra-carlito`, `fonts-crosextra-caladea` e `fonts-liberation` para fidelidade com Calibri/Cambria.
- **ONLYOFFICE removido:** sem serviço `onlyoffice` no `dev-compose.yml`, sem `ONLYOFFICE_*` nos composes/envs, sem conversor HTTP no código. Com isso, a Issue #31 (JWT do Document Server) fica moot: sem Document Server, não há JWT para autenticar.
- Pipeline preservado: validação de placeholders, snapshot cifrado de contexto, `R0`, revisões incrementais e assinatura seguem intactos; falha de conversão marca o contrato aplicado como `failed` com `generationError`, sem 500 genérico.

## Emenda — 2026-10-07 (propagação da versão publicada a contratos aplicados sem assinatura)

- **Publicar propaga:** ao publicar uma nova versão DOCX, contratos aplicados do mesmo modelo ainda sem nenhuma assinatura (de qualquer parte) passam para a nova versão e voltam para geração/re-renderização em background.
- **Sem R0:** a linha é atualizada no lugar (versão, título, conteúdo, snapshot limpo).
- **Com R0 (ready/pending) e sem assinatura:** a linha antiga é cancelada com o R0 preservado como histórico (processo de assinatura cancelado com evento de auditoria) e uma linha substituta é criada em `generating`.
- **Com assinatura (mesmo parcial):** o contrato aplicado permanece congelado; a correção exige substituição explícita manual.
- **Reprocessamento manual:** o botão "Reprocessar PDF" (card do acompanhamento e aba Documentos) volta qualquer contrato aplicado sem assinatura para geração com o contexto reconstruído dos dados atuais — ex.: dado do paciente alterado depois do R0. Com R0, usa a mesma substituição com histórico preservado; com assinatura, é bloqueado (409).

## Emenda — 2026-12-21 (editor DOCX embutido para planos com `contracts.editor`)

Revisa, só para clínicas com a funcionalidade `contracts.editor` (Standard e Pró, ADR 0010), a frase "Não há editor DOCX embarcado no sistema" da emenda de 2026-10-07.

- O painel do draft embute o editor Eigenpal (`@docx-editor.dev/react`, `core`, `fonts` e `i18n` com a barra em pt-BR, Apache-2.0). Ele roda só no navegador, num chunk carregado sob demanda, sem servidor de editor e sem pacotes Pro. Usa apenas as fontes empacotadas, sem Google Fonts nem fontes do computador (`localFonts: 'off'`).
- Um painel de variáveis insere os placeholders no cursor e os permite na configuração do draft. "Salvar rascunho" serializa o DOCX no navegador e reutiliza o upload e o `PUT /draft` existentes, com a mesma validação de placeholders. Publicação, materialização, PDF e assinatura não mudam.
- Sem `contracts.editor`, continua valendo a autoria no Word ou no LibreOffice, com importação e download do DOCX.

## Emenda — 2026-12-26 (configuração de materialização derivada do DOCX)

A clínica deixa de escolher contextos, variáveis permitidas e obrigatórias: toda variável do catálogo fechado pode ser usada, e a plataforma decide o que é obrigatório. Substitui o que o editor embutido (emenda de 2026-12-21) e a versão publicada diziam sobre configuração manual.

- **Derivação:** ao salvar o draft (com `contracts.generation`) e ao publicar, a configuração sai do DOCX: permitidas são as variáveis usadas; obrigatórias, as usadas menos `application.date`, opcional por natureza; contextos habilitados, só os dessas variáveis, para o snapshot cifrado continuar mínimo. Mesmas colunas, sem migration. Variável desconhecida é recusada (400) pelo nome.
- **API:** `PUT /draft` recebe só `objectKey`, `contentType`, `contentHash` e `size`; configuração enviada por uma aba antiga é ignorada. `PUT /draft/configuration` e `GET /api/contracts/placeholders` foram removidos. Sem `contracts.generation`, o draft continua sem configuração.
- **Publicação:** deriva dos bytes do draft, então publica draft antigo ou sem configuração. Publicar o mesmo DOCX da versão corrente a mantém, ainda que ela tenha configuração manual: uma versão nova seria propagada aos contratos aplicados sem assinatura, cancelando R0 e links sem a clínica ter mudado o documento. Para adotar a regra nova, basta alterar o documento e publicar.
- **Versões publicadas:** continuam imutáveis e geram com a própria configuração.
- **Campos entre chaves:** o draft é conferido como o Docxtemplater o lê, sem aparar espaços. Nome fora do catálogo, chave ou bloco sem par, `{.}` fora do bloco dos procedimentos e bloco que a geração não montaria são recusados (400), com o trecho como escrito. A detecção é um módulo único (`@clinicare/config/contract-template`), usado pela API e pelo editor. A rigidez vale ao salvar (com `contracts.generation`) e ao publicar; a geração das versões publicadas e a importação sem geração continuam tolerantes.
- **Dado ausente:** a geração falha com `CONTRACT_CONTEXT_INCOMPLETE` e uma mensagem em português com o que completar. O contexto incompleto não é gravado como snapshot, e um incompleto já gravado é refeito no retry; snapshot de contrato gerado não muda.

## Emenda — 2026-12-26 (catálogo de variáveis em português, versão 2.5)

Substitui o catálogo de oito variáveis e a regra "todas obrigatórias menos `application.date`" da emenda anterior. O restante permanece.

- **Fonte única:** `@clinicare/config/contract-variables` lista as variáveis por grupo (paciente, clínica, profissional, contratação, valores e datas), com rótulo, exemplo, texto que entra no documento e se impede a geração quando vazia. A API resolve cada chave (`apps/api/src/contract-values.ts`); o editor mostra a mesma lista.
- **Chaves antigas:** `patient.name`, `patient.cpf`, `patient.birthDate`, `professional.name`, `professional.registration`, `clinic.name`, `application.date` e `plan.procedures` valem para sempre, também em documentos novos, com o mesmo valor de antes. Só o CPF difere da chave nova: `patient.cpf` sai sem pontuação, como sempre saiu; `paciente.cpf`, formatado.
- **Vazio:** `block` impede a geração e a mensagem diz o que falta e onde preencher. `blank` é só para o que é opcional por natureza: data prevista, data do evento (fora de evento), validade, forma de pagamento e parcelas (sem registro).
- **Fontes dos valores:** cadastro do paciente, da clínica e do profissional que gera; acompanhamento (nome, procedimentos, sessões, data do evento, validade, preço); pagamentos não excluídos (valor pago e forma de pagamento); vencimentos (parcelas). O plano aberto direto na ficha gera na hora, antes de haver pagamento ou parcela: esses campos saem em branco até "Reprocessar PDF".
- **Contrato de evento:** não tem valor total, por extenso nem saldo (o valor realizado começa em zero e cresce a cada atendimento). Um modelo que os use não gera no evento e a mensagem pede para tirar o campo e publicar de novo.
- **Snapshot:** guarda só as variáveis que o documento usa, cada uma no caminho em que está escrita nele, o que mantém o formato dos snapshots anteriores para as chaves antigas. Com data de hoje ou idade, uma nova tentativa sem documento lê os dados de novo; contrato já gerado não muda.
- **Configuração:** as mesmas colunas, sem constraint nova. Os contextos são o começo de cada chave; os cinco antigos vão sempre e os novos só quando usados, então um documento só com chaves antigas deriva a mesma configuração da 2.4. Versão publicada com chaves novas não gera na 2.4: num rollback, esses contratos ficam em `failed` até voltar à 2.5.
- **Paciente:** RG, endereço, estado civil e profissão passam a existir no cadastro (migration 0067), opcionais, cifrados como o CPF e citados na Política de Privacidade.
