# Site da clínica: HTML pronto, uma só versão e endereço que não muda de dono

- **Status:** Aceito.
- **Data:** 2026-12-23.

## Contexto

A clínica do plano Pró divulga um endereço no WhatsApp e no Instagram. A página precisa aparecer na prévia do link, abrir rápido, não rastrear o visitante e transformar interesse em oportunidade do CRM, sem expor dado interno.

## Decisão

**HTML do servidor, sem JavaScript.** `GET /c/:slug` responde a página inteira, montada por `renderClinicSite`, com CSP que proíbe script, texto sempre escapado e nenhum recurso de terceiros. A prévia do editor usa o mesmo renderizador.

**Uma só versão do conteúdo.** Não há rascunho separado do publicado. Antes de publicar, nada é público. Num site no ar, salvar vale na hora, e a prévia mostra os dados ainda não salvos. Foto enviada, removida ou reordenada também vale na hora. Uma versão publicada à parte exigiria duplicar textos, procedimentos e o ciclo de vida das fotos.

**Endereço.** De 3 a 40 caracteres, minúsculas, números e hífen, fora de uma lista de reservados. Todo endereço fica em `clinic_site_slugs`, cuja chave primária garante a unicidade também na corrida (409). O endereço que **já foi ao ar** continua reservado à clínica depois de trocado: responde 404, sem redirecionar, e ela pode voltar a ele. Ele está impresso e em mensagens antigas, e outra clínica não pode recebê-las. O que nunca foi ao ar é liberado. Cada clínica acumula no máximo 10.

**No ar** quer dizer publicado, clínica ativa e `clinic.website` no plano. Qualquer outro caso, inclusive endereço que nunca existiu, é o mesmo 404, com `noindex` e `no-store`. Publicar exige WhatsApp, e o site no ar não pode ficar sem ele.

**Conteúdo público não é cifrado.** A página lê só o que mostra: nome e logo da clínica, o conteúdo do site, nome, duração e preço (quando escolhido) dos procedimentos ativos e as fotos.

**Fotos.** Até 8, de até 1600 px e 2 MB, com o detector da logo. O servidor tira os metadados (EXIF, XMP, texto) antes de guardar e lê as dimensões do arquivo. Os objetos são privados; a API os entrega ao público só com o site no ar, com `private, no-cache`, para despublicar valer na requisição seguinte.

**Formulário.** `POST /c/:slug`, `application/x-www-form-urlencoded`, até 16 KB. Consentimento obrigatório, honeypot que finge sucesso, limite de 10 envios por IP a cada 10 minutos e 30 contatos por clínica por hora, em memória. Cria a oportunidade com `createSiteOpportunity`, sem consultar pacientes; a data do consentimento vai na observação (cifrada) da oportunidade, junto da mensagem. Sem `crm.pipeline`, a página sai sem formulário e um envio antigo volta a ela sem gravar e sem anunciar sucesso.

**Envio cruzado.** Não há sessão nem cookie, então não existe credencial para um CSRF aproveitar, e um token não impediria o robô que lê a página. O que resta é uma página de terceiros disparar envios pelos visitantes dela: recusamos quando `Sec-Fetch-Site` é de outro site ou, sem ele, quando o `Origin` é diferente do endereço público. Quem forja cabeçalhos é contido pelos limites.

**Endereço público** vem de `PUBLIC_APP_URL` (ou `BETTER_AUTH_URL`), nunca do cabeçalho `Host`.

**Acesso.** O editor exige `clinic.manage` e `clinic.website`.

## Consequências

- Não há como preparar uma mudança num site no ar e publicá-la depois.
- Não há `sitemap`: ele listaria as clínicas clientes. Os buscadores chegam pelos links que a clínica divulga.
- Os limites de envio valem por processo e zeram no reinício. Uma enxurrada pode esgotar o limite da clínica e recusar contatos de verdade por até uma hora; o WhatsApp continua na página.
- O consentimento fica num texto que a clínica pode editar. O registro que não muda é a auditoria da criação da oportunidade, de origem `site`, que só nasce de um envio com consentimento.
- Foto enviada direto à API, sem passar pelo navegador, perde a orientação gravada em EXIF.
