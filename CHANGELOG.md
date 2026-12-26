# Changelog

Este projeto usa [versionamento semântico](https://semver.org/lang/pt-BR/). A versão vale para o monorepo inteiro e fica no `package.json` da raiz e de cada workspace.

Cada bloco entregue entra em **Não lançado**. No lançamento, a seção recebe o número e a data, e o commit em `main` recebe a tag `vX.Y.Z`.

## [2.6.0] - 2026-12-26

### Adicionado
- Formulários de anamnese: histórico de alterações, com quem mudou, quando e o quê. Mostra o que mudar a partir desta versão.
- Testes automáticos no GitHub em cada pull request: tipos, testes unitários, web e integração com PostgreSQL e storage.

### Alterado
- Corrigir o telefone do paciente para outro número cancela na hora os links de assinatura pendentes, e quem ainda não terminou de assinar recomeça pelo número novo. O app avisa que é preciso enviar de novo.
- Contrato que nunca chegou a ninguém pelo WhatsApp é enviado ao número corrigido, se o envio automático estiver ligado.
- Anamnese: marcar "Nenhum destes" desmarca as outras opções, e marcar outra desmarca "Nenhum destes".

### Corrigido
- Depois de recusar uma imagem grande demais, o app podia mostrar um erro sem relação ou falhar no pedido seguinte.
- Um número errado que já tivesse digitado o código poderia voltar a abrir o documento depois da assinatura do paciente.
- Possíveis travamentos ao aceitar uma assinatura do GOV.BR ou publicar um contrato durante outra alteração no mesmo acompanhamento.

## [2.5.0] - 2026-12-26

### Adicionado
- Modo noturno em todo o app: siga o sistema (padrão) ou escolha Claro ou Escuro no menu do usuário ou em Configurações. Contratos, recibos, assinaturas e impressões continuam claros (ADR 0031).
- Contratos: envie o link de assinatura pelo WhatsApp da clínica com um clique, na ficha do paciente e em Documentos, e veja quando foi enviado (ADR 0029).
- Configurações > WhatsApp: opção para enviar o contrato sozinho quando ele fica pronto, das 8h às 20h. Começa desligada e não envia o que já esperava assinatura. O texto fica em Mensagens, "Contrato para assinar".
- Contratos: variáveis novas em português, agrupadas por paciente, clínica, profissional, contratação, valores e datas. As antigas continuam valendo.
- Pacientes: RG, endereço, estado civil e profissão, opcionais e cifrados, para usar nos contratos.
- Anamnese: o paciente responde em etapas curtas, com revisão antes de enviar e retomada de onde parou.
- Anamnese: respostas de alerta aparecem no topo da ficha e ao registrar o atendimento. O link público não revela quais respostas geram alerta (ADR 0030).
- Anamnese: quatro modelos prontos (facial, corporal, laser e depilação, injetáveis), que o profissional responsável precisa revisar antes de usar.
- Novo ícone do Clínicare na aba do navegador e na tela inicial do celular.

### Alterado
- Contratos: a lista de variáveis tem busca, grupos que abrem e fecham, exemplos e uma marca nas que o contrato já usa.
- Contratos: campos opcionais (data prevista, data do evento, validade, forma de pagamento e parcelas) saem em branco quando não há registro.
- Anamnese: editor com seções, arrastar para ordenar, alertas e prévia de celular, e respostas em resumo por seção, pronto para imprimir.
- Anamnese: profissionais também criam e editam formulários. Excluir continua só com o administrador.
- Assinar um contrato encerra os outros links de assinatura daquele paciente para o documento.
- Política de Privacidade cita os novos dados do paciente (versão 2026-12-27).

### Corrigido
- Contratos: a variável só entra depois que você clica no ponto do texto; antes, podia ir parar no começo do contrato.
- Contratos: depois de corrigir o telefone do paciente, o link novo pede os dígitos do número novo, e os links antigos deixam de valer.
- Anamnese: a descrição do formulário não se perde mais ao editar.

## [2.4.0] - 2026-12-26

### Alterado
- Contratos: a clínica não escolhe mais quais dados o contrato pode usar nem quais são obrigatórios. Toda variável está sempre disponível, e o sistema exige o que o documento usa; a data de aplicação é opcional e fica em branco. Versões já publicadas continuam gerando como foram publicadas.
- O contrato modelo é criado com nome, tipo e, se quiser, um DOCX, e abre direto no editor, com as variáveis agrupadas ao lado (abaixo, em telas pequenas).
- Quando falta um dado para gerar o contrato, a mensagem diz em português o que completar.
- Salvar, publicar e importar recusam, mostrando o trecho, qualquer campo entre chaves que sairia em branco ou impediria a geração: nome escrito errado ou com espaços e acentos, chave ou bloco sem par. Versões já publicadas não mudam.
- Quando a geração do contrato falha, o cartão, o histórico e o resumo do paciente mostram o que completar; erro técnico aparece como mensagem genérica.
- O botão da variável de procedimentos não insere mais um segundo ☒. Documentos já escritos continuam como estão até o símbolo ser apagado e publicados de novo.
- API: `PUT /api/contracts/:id/draft` passa a ignorar a configuração enviada, e `PUT /api/contracts/:id/draft/configuration` e `GET /api/contracts/placeholders` deixam de existir.

### Corrigido
- Gerar de novo um contrato depois de completar o cadastro usa os dados novos, inclusive nos que já tinham falhado.

## [2.3.0] - 2026-12-26

### Adicionado
- WhatsApp automático (plano Pró): a clínica conecta o próprio número por QR code e a confirmação de presença, com o link de sempre, sai sozinha na véspera, de segunda a sábado, das 9h às 18h (a de segunda sai no sábado). Não alcança quem já confirmou nem quem recebeu o link à mão, e nunca repete um envio. A conexão é não oficial (WuzAPI), e o WhatsApp pode bloquear o número. Entra na exportação dos dados do paciente; encerrar ou apagar a clínica desconecta o número (ADR 0028, migration 0066).

### Alterado
- Política de privacidade na versão 2026-12-26: as mensagens saem do número da clínica, à mão ou automaticamente, o Clínicare não guarda o conteúdo e o WhatsApp (Meta) recebe o número e a mensagem.

### Implantação
- O `docker-compose.yml` ganhou o serviço `whatsapp`. Antes de atualizar, crie o banco `clinicare_whatsapp` e defina `WHATSAPP_ADMIN_TOKEN`, `WHATSAPP_ENCRYPTION_KEY`, `WHATSAPP_HMAC_KEY`, `WHATSAPP_DB_HOST`, `WHATSAPP_DB_USER` e `WHATSAPP_DB_PASSWORD` (veja o `.env.example`).

## [2.2.0] - 2026-12-26

### Adicionado
- Painel administrativo: quantidade de arquivos e espaço usado no storage por clínica, só os totais. A API mede o bucket pouco depois de subir e a cada 6 horas e grava no banco (migration 0065); o painel só lê, sem credencial do storage. Ao atualizar, suba a API antes do painel.

## [2.1.0] - 2026-12-25

### Adicionado
- Arquivar e reativar paciente (todos os planos), só para o administrador: o que impede é mostrado em lista, o saldo em aberto pede confirmação, a ficha fica só para leitura e cada ação entra na auditoria da clínica. A lista de pacientes pode mostrar os arquivados.
- Recepção e caixa do dia (todos os planos): fila de hoje com a chegada do paciente e o saldo de quem vai pagar, e o caixa do dia por forma de pagamento. A recepção vê no caixa só o que registrou; o administrador vê tudo, também por pessoa.
- Cartão de débito como forma de pagamento, sempre em uma parcela. Todo pagamento novo guarda quem registrou e quem excluiu.
- Evolução clínica (planos Standard e Pró): texto que não se edita, com retificação e anulação visíveis, e a lista de problemas, alergias, medicamentos e observações do paciente. Entra na exportação dos dados do paciente, impede apagar o cadastro e a recepção não vê nada. Sem o recurso, o que já foi escrito continua legível.
- Anexos e exames do paciente (planos Standard e Pró): exame, documento, receita ou outro em PDF, JPEG, PNG ou WebP de até 20 MB, enviado direto ao storage e conferido pelo conteúdo, com download por link de 5 minutos e exclusão com motivo. Entra na exportação dos dados do paciente, impede apagar o cadastro e a recepção não vê. Sem o recurso, o que já foi guardado continua legível.
- Política de privacidade e termos de uso em `packages/config`, e consentimento registrado nos formulários públicos, sem IP, incluído na exportação dos dados do paciente. Rota pública com a identificação da clínica para a política.
- Bloqueios de horário e encaixes na agenda (todos os planos): bloqueio de um profissional ou da clínica toda, com repetição semanal opcional, e aviso ao agendar sobre bloqueio ou outro horário, com a opção de marcar como encaixe.
- Relatório mensal gerencial (plano Pró): atendimentos, faltas, cancelados, pacientes novos, produção por profissional e por serviço, recebido e a posição de hoje do a receber e em atraso.
- Orçamento online (plano Pró): combo, plano ou procedimentos com desconto, entrada e parcelas, enviado por link em que o paciente lê e aceita, vê o Pix da entrada e a equipe abre o acompanhamento com o preço negociado. Selo no quadro do CRM, valor no radar de orçamento parado, pendência no painel do dia, modelo de mensagem próprio e inclusão na exportação dos dados do paciente. Arquivar o paciente cancela os orçamentos não aceitos. Cancelar um orçamento que mudou de situação desde que foi aberto na tela é recusado. A primeira parcela não vence antes da validade, combo fora da vigência não é orçado, o aceite exige a versão vigente dos textos, e excluir o cartão é recusado com orçamento aceito e cancela os demais.
- Apagar paciente (todos os planos), só para o administrador e só para o cadastro sem registro clínico ou financeiro, como o criado por engano: a tela recebe antes o que será removido, a confirmação é o nome completo e a auditoria guarda só o id e as contagens.
- A receber com vencimento (planos Standard e Pró): parcelas com data por acompanhamento ou avulso, quitadas pelos pagamentos da mais antiga para a mais nova, lista de atrasados, a vencer e sem vencimento, “Parcela atrasada” no radar e pendência no painel do dia. Entra na exportação dos dados do paciente. Os saldos existentes ficam sem vencimento; sem o recurso, o que já foi combinado continua valendo e pode ser removido.
- Encerramento de clínica pela CLI (`manage tenant close`, `export`, `deliver`, `closure` e `reopen`): bloqueia a clínica com carência de 60 dias, gera o pacote com os dados de todos os pacientes e da clínica, numa pasta que abre sem internet e com manifesto de SHA-256, e registra a confirmação de entrega. Veja o [runbook](docs/runbooks/encerramento-de-clinica.md).
- Apagamento de clínica encerrada (`manage tenant erase`), só num terminal, digitando o nome dela e `APAGAR`: exige os 60 dias e a confirmação de entrega, apaga os arquivos e depois o banco numa transação só, mantém intactas as outras clínicas e as contas que são de mais de uma, e devolve um recibo sem dado de paciente. Repetir o comando retoma de onde parou.
- Limpeza de arquivos sem referência no banco (`manage storage orphans`): lista e, com `--delete` e o nome do bucket digitado, apaga os que têm mais de 24 horas.
- Listagem do storage (`manage storage list [--tenant <id>]`): cada arquivo com tipo, clínica, paciente ou usuário, data, tamanho e chave. Só leitura.

- Tela Recepção: quem aguarda e há quanto tempo, quem falta chegar, receber na própria linha, com troco no dinheiro, e o caixa do dia.
- Páginas de Privacidade e de Termos, com links no login, no cadastro, no convite e na landing. Aberta pelo link de uma clínica, a política mostra os dados do cadastro dela.
- Alergias ativas em destaque na ficha, no atendimento e antes de registrar um atendimento.

### Alterado
- Ficha do paciente refeita, com topo fixo e abas: Resumo, Atendimentos, Prontuário, Anexos, Acompanhamentos, Orçamentos, Financeiro e Cadastro. Cada pessoa vê só as abas do seu acesso.
- “Sair” passa para o menu que abre no perfil, no rodapé da barra lateral.
- “Saldo em aberto”, no radar, passa a contar só a parte sem vencimento; o que tem data fica em “Parcela atrasada” ou ainda vai vencer.
- Paciente arquivado sai da agenda, do radar, do CRM, do painel do dia, das assinaturas pendentes, dos inscritos em eventos e do “a receber”; o que foi recebido e produzido continua no relatório e no repasse. **Os pacientes que já estavam desativados seguem a mesma regra**, então o “a receber” diminui pelo saldo deles.
- Paciente arquivado não aceita nenhuma escrita, inclusive pagamento e cobrança por Pix, e seus links de anamnese deixam de valer.
- **A anamnese por link e a confirmação de presença exigem o consentimento** (`consent` e `consentVersion`): sem ele respondem 400, e nenhum rascunho é gravado. O formulário do site passa a mostrar o link para a Política de Privacidade. A anamnese por link ganhou limite por IP.
- A anamnese por link salva o rascunho sozinha depois do consentimento, com a hora do último salvamento à vista, e manda o que falta ao sair da página. Sem conexão ou com muitas tentativas, tenta de novo; se o link deixou de valer, para e avisa. Nada fica guardado no aparelho.
- As fontes do aplicativo passam a ser servidas pelo próprio sistema: nenhuma tela chama o Google, e a Política de Privacidade deixa de citá-lo.
- Remarcar um agendamento limpa a chegada registrada, e marcar falta de quem chegou exige desfazer a chegada antes.
- **Agendar ou remarcar sobre outro horário do mesmo profissional, ou sobre um bloqueio, passa a ser recusado** (409) até ser marcado como encaixe. Os sobrepostos que já existiam continuam abrindo e podendo ser concluídos.
- **Combo fora da vigência não abre mais acompanhamento**, direto ou por evento (409), com a mesma regra de dia civil do orçamento; no evento, o dia do fim agora vale inteiro. Orçamento já enviado ou aceito continua abrindo. O novo acompanhamento e o orçamento deixam de oferecer esse combo e dizem as datas dele.
- O pagamento feito ao confirmar um atendimento fica ligado ao agendamento, e a agenda devolve o que já entrou nos agendamentos em aberto.
- Os arquivos novos no storage ficam em pastas por clínica, paciente ou usuário e por tipo, só com IDs na chave (ADR 0027; a migration 0064 ajusta os CHECKs). Os antigos continuam onde estão e valendo.
- O painel e `reactivate-tenant` recusam desbloquear clínica com encerramento aberto.

### Corrigido
- O rascunho de um modelo de contrato só aceita arquivo enviado pela própria clínica, ou o que ele já tem.
- A fila de limpeza de arquivos passa a ser processada pela própria API, a cada 15 minutos; antes, o que sobrava no storage ficava lá.
- Gerar o documento de um contrato confere de novo, depois de copiar o PDF, se o paciente continua ativo, e nem ele nem o anexo gravam registro apontando para um arquivo que a limpeza já apagou.
- A agenda mostra os agendamentos de qualquer semana; antes, além de uns 14 dias, ela parecia livre.
- A Semana da agenda vai de segunda a sábado, abre o domingo quando há agendamento ou bloqueio pontual nele, ou quando é hoje, e estende as horas até caber o que está marcado; antes, o que caía no fim de semana ou fora das 7h às 21h ficava gravado e invisível. A visão Dia passa por todos os dias.
- Repetir a confirmação de um atendimento depois de uma falha não lança outro pagamento.
- Agendamento que passa da meia-noite, como das 23h à 0h, pode ser criado e editado digitando os horários, com aviso de que termina no dia seguinte; antes, era recusado.

### Removido
- `DELETE /api/patients/:id`, substituída pelo arquivamento. Qualquer papel a usava; arquivar é só do administrador.

## [2.0.0] - 2026-12-25

### Adicionado
- Versionamento do monorepo e este changelog.
- Equipe com acessos separados (planos Standard e Pró; sem o recurso entra só o administrador mais antigo de e-mail confirmado, e o acesso dos demais volta junto com o plano): papéis de administrador, profissional e recepção, convites por e-mail ou link, gestão de papéis e desativação, e auditoria da clínica. A API nega por padrão e não entrega dado clínico à recepção nem valores recebidos ou a receber ao profissional.
- Quem atende: agendamentos aceitam o profissional e cada atendimento registra quem o realizou.
- Recuperação de senha por e-mail, com link de uso único que vale uma hora.
- Remoção da equipe de quem nunca confirmou o e-mail e não tem histórico na clínica.
- Logo da clínica, enviada por quem administra, e foto de cada pessoa, em todos os planos: PNG, JPEG ou WebP de até 2 MB e 2048 px por lado, guardados em storage privado e servidos pela API.
- Cobrança por Pix (planos Standard e Pró): chave da clínica cifrada, QR de teste para conferir o recebedor e copia e cola do saldo de um acompanhamento, sem provedor e sem baixa automática.
- Mensagens prontas de WhatsApp para confirmação, cobrança, retorno e recuperação, com texto editável pela gestão e envio manual pelo `wa.me`.
- Confirmação pelo paciente na véspera (planos Standard e Pró): lista dos agendamentos do próximo dia com agenda, link público de confirmação e a resposta na agenda, sem mudar o status do agendamento.
- Agendamentos e atendimentos informam o nome de quem atende ou atendeu, mesmo com a pessoa desativada.
- O convite avisa, antes do formulário, quando a clínica está sem o recurso de equipe.
- Exportação dos dados do paciente (LGPD): o administrador baixa um ZIP com `dados.json`, um `resumo.html` que abre sem internet, as fotos e os contratos. O que foi cancelado ou excluído sai marcado, o que não pôde ser lido é avisado e cada exportação fica na auditoria da clínica.
- Financeiro completo (plano Pró): despesas com categoria, vencimento, pagamento e exclusão com motivo; relatório mensal com recebido, despesas pagas, sobra, comparação com o mês anterior, série de 12 meses, o que há a receber e as despesas em aberto.
- Repasse por profissional (plano Pró): percentual por pessoa com data de início, calculado sobre o que o paciente já pagou das sessões realizadas, sem gerar pagamento.
- Recibo do pagamento com valor por extenso, em todos os planos.
- CNPJ, endereço e telefone da clínica editáveis por quem a administra.
- CRM em Kanban (plano Pró), em Oportunidades: quadro para arrastar ou mover pelo menu, com etapas fixas, ordem definida pelo cartão vizinho, motivo de perda, histórico e conversão em paciente que reaproveita o cadastro existente. A exportação dos dados do paciente passa a incluir as oportunidades ligadas a ele.
- Radar de recuperação (plano Pró): risco de falta, orçamento parado, retorno vencido e saldo em aberto, com o que foi chamado, recuperado ou dispensado e o valor recuperado no mês. Procedimentos ganham o intervalo de retorno em dias, e a exportação dos dados do paciente inclui as ações do radar.
- Chamados recentes no radar: quem foi chamado nos últimos 30 dias e já saiu das listas continua à mão para marcar o recuperado ou dispensar.
- Painel do dia na tela inicial: agenda de hoje com quem atende e a confirmação do paciente, recebido e a receber do dia e o que fazer agora, cada pessoa vendo só o que o seu acesso alcança.
- Site da clínica (plano Pró), com editor e prévia: endereço próprio em `/c/…`, procedimentos, seis paletas de cor, até 8 fotos sem metadados e formulário “Tenho interesse” que funciona sem JavaScript e cria uma oportunidade no CRM.
- Mapa de aplicações (plano Pró), em cinco desenhos na tela do atendimento: onde foi aplicado, qual produto e quanto em cada atendimento, com totais por produto e unidade, lista de produtos da clínica e o mapa da sessão anterior. Aparece no histórico do paciente e na exportação dos dados dele; a recepção não vê, e sem o recurso os mapas já feitos ficam só para leitura.
- Atualização sobre banco em uso: a migration espera pouco por cada trava, tenta de novo e, se não conseguir, a API não sobe e o banco fica como estava. A 1.x deve ser parada, com backup, antes de subir a 2.0.
- Limites de acesso por IP no site público, retirada dos metadados também da logo e da foto de perfil, e arquivos acima de 50 MB listados, com o motivo, em vez de entrarem na exportação de dados do paciente.

### Alterado
- Na ficha, cada contrato do acompanhamento é uma linha: título, quem falta assinar e uma ação em destaque; o histórico abre em um clique e as ações raras ficam num menu. O estado deixa de dizer "Assinado" quando só o paciente assinou.
- Telas de assinatura e histórico de assinaturas na ficha mostram um único documento atual, com um só download; as revisões anteriores ficam num histórico recolhido. O que é guardado não muda (#70).
- A tela inicial mostra o que fazer hoje, no lugar dos contadores, da busca de pacientes e do painel de assinaturas.
- O menu lateral põe o uso diário primeiro e agrupa Cadastros e Clínica; no celular, a barra leva também a Oportunidades e Financeiro, conforme o acesso.
- Sair da conta com alterações por salvar pede confirmação.
- Agendamento confirmado não pode mais ser remarcado nem ter o profissional trocado; agendamento cancelado ou com falta não troca de profissional.
- Criar acompanhamento com contrato a gerar sem perfil profissional é recusado na hora, em vez de deixar o contrato com falha.
- O estado da conta e a conclusão do cadastro devolvem da clínica apenas o identificador e o nome.
- O histórico do paciente devolve dos agendamentos apenas os campos usados, sem as colunas cifradas das notas.
- Todo atendimento avulso novo, ao ser realizado, gera uma cobrança com o preço do procedimento: entra no a receber, aceita pagamento, Pix e recibo, aparece no radar e passa a ter valor no repasse. Cancelar o atendimento cancela a cobrança e mantém o que já foi pago no recebido. Os avulsos anteriores ficam como estão.

### Corrigido
- Item de evento com atendimento cancelado pode ser deixado de fora, mesmo com o agendamento já confirmado.
- Sessão já realizada não conta mais também como reservada: dá para agendar todas as sessões contratadas de um combo ou plano.
- Pagamento não é registrado em dobro quando a conexão cai: sem rede o envio falha na hora, em vez de sair depois sem aviso, e repetir a mesma tentativa, mesmo depois de fechar o diálogo, não lança outro pagamento.
- Registrar um atendimento avulso pela ficha do paciente, sem agendamento, era recusado pela API.

## 1.x

Versões anteriores à 2.0 não foram numeradas. A base da 2.0 é o commit `a3b64b4`, de 2026-12-21.
