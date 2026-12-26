// O que a API e o editor reconhecem como campo num DOCX de contrato. Os dois usam este módulo, para não divergirem.
import { CONTRACT_VARIABLE_GROUPS } from './contract-variables';

// Ordem das chaves antigas preservada: um documento só com elas deriva a mesma configuração de antes.
const LEGACY_KEYS = [
  'patient.name',
  'patient.cpf',
  'patient.birthDate',
  'professional.name',
  'professional.registration',
  'clinic.name',
  'application.date',
  'plan.procedures',
];
const CATALOG = CONTRACT_VARIABLE_GROUPS.flatMap((group) => group.variables);

/** Variáveis que o contrato pode usar: as do catálogo e as chaves antigas. */
export const CONTRACT_VARIABLE_KEYS: readonly string[] = [...LEGACY_KEYS, ...CATALOG.map((variable) => variable.key)];
// As que são listas: só dentro do bloco delas vale `{.}`.
const LIST_KEYS = CATALOG.filter((variable) => variable.snippet.startsWith('{#')).flatMap((variable) => [variable.key, ...(variable.legacyKeys ?? [])]);

/** Partes do DOCX que o Docxtemplater preenche e que têm texto. */
export const CONTRACT_TEMPLATE_PART = /^word\/(document|header|footer|footnotes|comments|diagrams\/data|diagrams\/drawing)\d*\.xml$/;

/** `unknown`: campo completo que não existe. `broken`: chave ou bloco que não abre e fecha. `text` é o trecho como escrito. */
export type TemplateProblem = { kind: 'unknown' | 'broken'; text: string };

const isVariable = (name: string) => CONTRACT_VARIABLE_KEYS.includes(name);
// Só as cinco entidades que o Docxtemplater decodifica dentro de um campo.
const decode = (text: string) => text.replace(/&apos;/g, "'").replace(/&quot;/g, '"').replace(/&gt;/g, '>').replace(/&lt;/g, '<').replace(/&amp;/g, '&');

/**
 * Nomes entre chaves no XML sem as tags, como a geração das versões publicadas sempre leu: aceita espaços que o
 * Docxtemplater não apara e enxerga também texto excluído ou de campo do Word. Não mude: versões publicadas dependem disto.
 */
export function extractTemplateTags(xml: string): string[] {
  const text = xml.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/\s+/g, ' ');
  const tags: string[] = [];
  for (const match of text.matchAll(/{\s*([#^/]?)\s*([a-zA-Z][a-zA-Z0-9_.]*)\s*}/g)) tags.push(`${match[1] ?? ''}${match[2]!}`);
  return tags;
}

/** Texto que o Docxtemplater lê: o conteúdo de `w:t`, `a:t` e `m:t`, emendado entre runs e parágrafos. */
function templateText(xml: string) {
  return [...xml.matchAll(/<(w:t|a:t|m:t)(?:\s[^<>]*)?(?<!\/)>([^<]*)<\/\1>/g)].map((match) => match[2]).join('');
}

/**
 * Confere os campos entre chaves de cada parte do DOCX com as regras do Docxtemplater: nada é aparado, `#`, `^`, `-` e `/`
 * abrem e fecham blocos e `{.}` só vale no bloco de uma lista. Tudo o que sairia em branco ou falharia ao gerar vira
 * problema; `variables` são as variáveis usadas.
 */
export function inspectContractTemplate(parts: readonly string[]): { variables: string[]; problems: TemplateProblem[] } {
  const variables = new Set<string>(), named = new Set<string>();
  const problems = new Map<string, TemplateProblem>();
  const report = (kind: TemplateProblem['kind'], text: string) => { if (!problems.has(text)) problems.set(text, { kind, text }); };

  for (const xml of parts) {
    const text = templateText(xml);
    // Blocos abertos: cada parte do documento abre e fecha os seus.
    const open: { name: string; text: string; list: boolean }[] = [];
    let end = 0;
    for (const match of text.matchAll(/\{+[^{}]*\}*|\}+/g)) {
      const [found] = match;
      const before = text.slice(end, match.index);
      end = match.index + found.length;
      if (found.startsWith('}')) {
        report('broken', `${before.length > 20 ? `…${before.slice(-20)}` : before}${found}`.trim());
        continue;
      }
      const content = decode(found.replace(/^\{+|\}+$/g, ''));
      const block = /^[#^]([^]*)$/.exec(content) ?? /^-\S+\s([^]+)$/.exec(content);
      const close = content.startsWith('/') ? content.slice(1) : null;
      const name = block?.[1] ?? close ?? content;
      named.add(name.replace(/^[\s#^/]+|\s+$/g, ''));
      const written = decode(found);
      if (!/^\{[^{}]*\}$/.test(found)) {
        report('broken', written.trim());
      } else if (close !== null) {
        const last = open.at(-1);
        if (last && (close === '' || close === last.name)) open.pop();
        else report('broken', written);
      } else if (block) {
        if (isVariable(name)) variables.add(name);
        else report('unknown', written);
        open.push({ name, text: written, list: LIST_KEYS.includes(name) && !content.startsWith('^') });
      } else if (content === '.') {
        if (!open.some((item) => item.list)) report('broken', written);
      } else if (isVariable(content)) {
        variables.add(content);
      } else {
        report('unknown', written);
      }
    }
    for (const item of open) report('broken', item.text);
  }

  // O que a geração também lê fora do texto visível (excluído no controle de alterações, por exemplo).
  for (const xml of parts) {
    for (const tag of extractTemplateTags(xml)) {
      const name = tag.replace(/^[#^/]/, '');
      if (isVariable(name)) variables.add(name);
      else if (!named.has(name)) report('unknown', `{${tag}}`);
    }
  }
  return { variables: CONTRACT_VARIABLE_KEYS.filter((key) => variables.has(key)), problems: [...problems.values()] };
}

/** Os primeiros trechos, encurtados, e quantos ficaram de fora. */
export function shownTemplateProblems(problems: readonly TemplateProblem[]) {
  return {
    shown: problems.slice(0, 5).map(({ text }) => (text.length > 40 ? `${text.slice(0, 39)}…` : text)),
    hidden: Math.max(0, problems.length - 5),
  };
}

/** A recusa da API, em uma frase com o que fazer. */
export function templateProblemMessage(problems: readonly TemplateProblem[]): string {
  const { shown, hidden } = shownTemplateProblems(problems);
  const list = `${shown.join(', ')}${hidden ? ` e mais ${hidden}` : ''}`;
  const many = problems.length > 1;
  if (problems.some(({ kind }) => kind === 'broken')) {
    return `O documento tem ${many ? 'campos entre chaves com erro' : 'um campo entre chaves com erro'}: ${list}. Confira se cada chave e cada bloco abre e fecha, ou troque por uma variável da lista.`;
  }
  return many
    ? `O documento usa variáveis que não existem: ${list}. Apague ou troque por variáveis da lista.`
    : `O documento usa a variável ${list}, que não existe. Apague ou troque por uma variável da lista.`;
}
