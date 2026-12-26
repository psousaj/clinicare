/**
 * `resumo.html` da exportação (spec I): o mesmo objeto do `dados.json`, para ler sem internet. Sem script e sem
 * recurso externo. A renderização é genérica: uma seção nova no objeto aparece aqui sem mudar este arquivo.
 */
import { createHash } from 'node:crypto';

export type PatientExportData = {
  sobre: { geradoEm: string; fusoHorário: string; observações: string[] };
  clínica: { nome: string } & Record<string, unknown>;
  cadastro: { nomeCompleto: string } & Record<string, unknown>;
  [seção: string]: unknown;
};

const STYLE = `
:root{color-scheme:light}
*{box-sizing:border-box}
body{font:16px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;color:#1c1c1c;background:#fff;margin:0 auto;max-width:52rem;padding:1rem}
h1{font-size:1.4rem;margin:0 0 .25rem}
h2{font-size:1.15rem;margin:2rem 0 .5rem;border-bottom:2px solid #444;padding-bottom:.25rem}
header p{margin:.15rem 0}
dl{display:grid;grid-template-columns:minmax(9rem,32%) minmax(0,1fr);gap:.2rem .75rem;margin:0}
dt{font-weight:600}
dd{margin:0;overflow-wrap:anywhere}
.texto{white-space:pre-wrap}
.registro{border:1px solid #bbb;border-radius:.4rem;padding:.6rem .75rem;margin:.5rem 0}
ul{margin:0;padding-left:1.1rem}
.vazio{color:#555}
.tabela{overflow-x:auto}
table{border-collapse:collapse;width:100%}
th,td{border:1px solid #bbb;padding:.25rem .4rem;text-align:left;vertical-align:top}
@media (max-width:35rem){dl{grid-template-columns:minmax(0,1fr)}dd{margin-bottom:.4rem}}
@media print{body{max-width:none;padding:0;font-size:11pt}.tabela{overflow:visible}tr{break-inside:avoid}h2{break-after:avoid}dt,.registro dl>div{break-inside:avoid}a{color:inherit}}
`;

const CSP = `default-src 'none'; style-src 'sha256-${createHash('sha256').update(STYLE).digest('base64')}'; base-uri 'none'; form-action 'none'`;

const ENTITIES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const escapeHtml = (value: unknown) => String(value).replace(/[&<>"']/g, (character) => ENTITIES[character]!);

const ACRONYMS: Array<[RegExp, string]> = [[/\bip\b/g, 'IP'], [/\bcpf\b/g, 'CPF'], [/\brg\b/g, 'RG'], [/\bcnpj\b/g, 'CNPJ'], [/\bgov br\b/g, 'GOV.BR'], [/\bgb\b/g, 'GB'], [/\bemail\b/g, 'e-mail']];

/** `dataDeNascimento` → `Data de nascimento`. */
function label(key: string) {
  let text = key.replace(/(\p{Ll}|\p{N})(\p{Lu})/gu, '$1 $2').replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu, '$1 $2').toLocaleLowerCase('pt-BR');
  for (const [pattern, replacement] of ACRONYMS) text = text.replace(pattern, replacement);
  return text.charAt(0).toLocaleUpperCase('pt-BR') + text.slice(1);
}

/** Listas de registros iguais, que se leem melhor como tabela. */
const TABLES = new Set(['pontosDeAplicação', 'totaisDeAplicação']);

/** Só os caminhos que a exportação gera viram link. */
const FILE_PATH = /^(logo\.[a-z0-9]+|(fotos|contratos|anexos|modelos|site)\/[a-z0-9-]+\.[a-z0-9]+)$/;
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;
const CIVIL_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

export type ExportData = {
  sobre: PatientExportData['sobre'];
  clínica: PatientExportData['clínica'];
  [seção: string]: unknown;
};

export const renderPatientHtml = (data: PatientExportData): string => renderExportHtml(data, `Dados de ${data.cadastro.nomeCompleto}`);

/** Cada chave de `data`, fora `sobre`, vira uma seção. */
export function renderExportHtml(data: ExportData, title: string): string {
  const instant = new Intl.DateTimeFormat('pt-BR', { timeZone: data.sobre.fusoHorário, dateStyle: 'short', timeStyle: 'short' });

  const text = (value: string) => {
    if (INSTANT.test(value)) return escapeHtml(instant.format(new Date(value)));
    const civil = CIVIL_DATE.exec(value);
    if (civil) return `${civil[3]}/${civil[2]}/${civil[1]}`;
    return `<span class="texto">${escapeHtml(value)}</span>`;
  };
  const empty = (message: string) => `<span class="vazio">${message}</span>`;

  function render(value: unknown, key = ''): string {
    if (value === null || value === undefined || value === '') return empty('—');
    if (typeof value === 'boolean') return value ? 'Sim' : 'Não';
    if (typeof value === 'number') return escapeHtml(value);
    if (typeof value === 'string') {
      return key.startsWith('arquivo') && FILE_PATH.test(value) ? `<a href="${value}">Abrir arquivo</a>` : text(value);
    }
    if (Array.isArray(value)) {
      if (!value.length) return empty('Nenhum registro.');
      if (value.every((item) => item === null || typeof item !== 'object')) return `<ul>${value.map((item) => `<li>${render(item)}</li>`).join('')}</ul>`;
      if (TABLES.has(key)) return table(value as Array<Record<string, unknown>>);
      return value.map((item) => `<div class="registro">${render(item)}</div>`).join('');
    }
    const object = value as Record<string, unknown>;
    // Dinheiro: os centavos ficam no JSON; aqui basta o valor por extenso.
    if (typeof object.centavos === 'number' && typeof object.formatado === 'string') return escapeHtml(object.formatado);
    return `<dl>${Object.entries(object).map(([name, item]) => `<dt>${escapeHtml(label(name))}</dt><dd>${render(item, name)}</dd>`).join('')}</dl>`;
  }

  function table(rows: Array<Record<string, unknown>>) {
    const columns = Object.keys(rows[0]!);
    const header = columns.map((name) => `<th scope="col">${escapeHtml(label(name))}</th>`).join('');
    const body = rows.map((row) => `<tr>${columns.map((name) => `<td>${render(row[name], name)}</td>`).join('')}</tr>`).join('');
    return `<div class="tabela"><table><thead><tr>${header}</tr></thead><tbody>${body}</tbody></table></div>`;
  }

  const { sobre, ...sections } = data;
  return page(title, `<header>
<h1>${escapeHtml(title)}</h1>
<p>Clínica: ${escapeHtml(data.clínica.nome)}</p>
<p>Gerado em ${text(sobre.geradoEm)}</p>
<ul>${sobre.observações.map((note) => `<li>${escapeHtml(note)}</li>`).join('')}</ul>
</header>
<main>
${Object.entries(sections).map(([name, value]) => `<section>\n<h2>${escapeHtml(label(name))}</h2>\n${render(value, name)}\n</section>`).join('\n')}
</main>`);
}

/** Sem script nem recurso externo: a política de conteúdo só aceita o estilo daqui. */
const page = (title: string, body: string) => `<!doctype html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${escapeHtml(CSP)}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>${escapeHtml(title)}</title>
<style>${STYLE}</style>
</head>
<body>
${body}
</body>
</html>
`;

/** A capa do pacote da clínica: a pasta da clínica e a de cada paciente. Os caminhos são os que a exportação gerou. */
export function renderIndexHtml(data: { clinic: string; generatedAt: string; patients: Array<{ name: string; path: string; archived: boolean }> }): string {
  const list = data.patients.length
    ? `<ol>${data.patients.map((patient) => `<li><a href="${escapeHtml(patient.path)}">${escapeHtml(patient.name)}</a>${patient.archived ? ' <span class="vazio">(arquivado)</span>' : ''}</li>`).join('\n')}</ol>`
    : '<p class="vazio">Nenhum paciente.</p>';
  return page(`Dados de ${data.clinic}`, `<header>
<h1>Dados de ${escapeHtml(data.clinic)}</h1>
<p>Gerado em ${escapeHtml(data.generatedAt)}</p>
</header>
<main>
<section>
<h2>Clínica</h2>
<p><a href="clinica/resumo.html">Catálogo, equipe, financeiro, site e registros da clínica</a></p>
</section>
<section>
<h2>Pacientes</h2>
${list}
</section>
</main>`);
}
