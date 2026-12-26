import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const src = `${import.meta.dirname}/`;
const read = (file: string) => readFileSync(src + file, 'utf8');
const withoutComments = (text: string) => text.replace(/\/\*[\s\S]*?\*\/|(?<=^|\s)\/\/.*$/gm, '');
const theme = withoutComments(read('theme.css'));
const tokensOf = (block: string) => Object.fromEntries([...block.matchAll(/--([\w-]+):\s*([^;]+);/g)].map((match) => [match[1]!, match[2]!]));
const light = tokensOf(/:root,\s*\.paper \{([\s\S]*?)\n\}/.exec(theme)![1]!);
const dark = tokensOf(/\n {2}\.dark \{([\s\S]*?)\n {2}\}/.exec(theme)![1]!);

function luminance(hex: string) {
  const [r, g, b] = [1, 3, 5].map((at) => { const value = parseInt(hex.slice(at, at + 2), 16) / 255; return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4; }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
const contrast = (a: string, b: string) => { const [x, y] = [luminance(a), luminance(b)]; return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };

const surfaces = ['background', 'card', 'raised', 'popover', 'muted', 'hover'];
const onSurfaces = (names: string[], where = surfaces) => names.flatMap((name) => where.map((surface) => [name, surface] as const));
const textPairs = [
  ...onSurfaces(['foreground', 'foreground-soft', 'foreground-quiet', 'subtle', 'muted-foreground', 'primary', 'accent-foreground', 'success', 'warning', 'destructive', 'info']),
  ...onSurfaces(['foreground', 'foreground-soft', 'foreground-quiet', 'accent-foreground', 'primary'], ['accent', 'accent-strong', 'track']),
  ...['success', 'warning', 'danger', 'info', 'violet', 'orange'].map((name) => [`${name}-ink`, `${name}-soft`] as const),
  ['warning', 'warning-soft'], ['foreground', 'warning-soft'], ['foreground', 'danger-soft'],
  ['primary-foreground', 'primary'], ['brand-foreground', 'brand'], ['destructive-foreground', 'destructive'],
  ...[1, 2, 3, 4, 5, 6].map((n) => ['primary-foreground', `chart-${n}`] as const),
] as (readonly [string, string])[];
const controlPairs = [
  ...onSurfaces(['input', 'ring', 'chart-1', 'chart-2', 'chart-3', 'chart-4', 'chart-5', 'chart-6', 'warning-solid']),
  ...onSurfaces(['ring'], ['accent', 'accent-strong', 'brand', 'warning-soft', 'danger-soft']),
] as (readonly [string, string])[];
const failures = (tokens: Record<string, string>, pairs: (readonly [string, string])[], minimum: number) => pairs
  .map(([a, b]) => ({ pair: `${a} em ${b}`, ratio: contrast(tokens[a]!, tokens[b]!) }))
  .filter(({ ratio }) => !(ratio >= minimum)).map(({ pair, ratio }) => `${pair}: ${ratio.toFixed(2)}`);

describe('contraste', () => {
  it('no escuro, texto tem 4,5:1 ou mais', () => expect(failures(dark, textPairs, 4.5)).toEqual([]));
  it('no escuro, campo, foco e gráfico têm 3:1 ou mais', () => expect(failures(dark, controlPairs, 3)).toEqual([]));
  it('no claro, o texto que carrega informação tem 4,5:1 ou mais', () => {
    // `muted-foreground` e `subtle` já ficavam abaixo disso antes do modo escuro; o claro não mudou (ADR 0031).
    const strong = ['foreground', 'foreground-soft', 'foreground-quiet', 'primary', 'accent-foreground', 'success', 'warning', 'destructive', 'info'];
    expect(failures(light, onSurfaces(strong), 4.5)).toEqual([]);
    expect(failures(light, [['success-ink', 'success-soft'], ['warning-ink', 'warning-soft'], ['danger-ink', 'danger-soft'], ['info-ink', 'info-soft'], ['violet-ink', 'violet-soft'], ['orange-ink', 'orange-soft'], ['primary-foreground', 'primary'], ['brand-foreground', 'brand'], ['destructive-foreground', 'destructive']], 4.5)).toEqual([]);
  });
});

describe('tokens', () => {
  it('o tema claro continua com as cores de sempre', () => {
    expect(light).toMatchObject({
      background: '#f7f8f5', card: '#ffffff', muted: '#f1f5f1', foreground: '#25312d', 'muted-foreground': '#85908b', primary: '#26785f', 'primary-foreground': '#ffffff',
      accent: '#e8f2ed', 'accent-foreground': '#194d40', brand: '#194d40', ring: '#26785f', 'success-soft': '#cfe7dc', 'success-ink': '#124132', 'danger-soft': '#f8e4e1', 'danger-ink': '#8a2a1f', destructive: '#c0392b',
      paper: '#ffffff', 'paper-ink': '#25312d', 'chart-1': '#26785f', 'chart-2': '#e0a94a',
    });
  });

  it('o escuro redefine toda cor do claro, menos papel, véu e nomes antigos', () => {
    const constant = ['overlay', 'paper', 'paper-ink', 'plate-deep', 'plate-mid', 'ink', 'line', 'green', 'deep', 'soft'];
    expect(Object.keys(light).filter((name) => !(name in dark))).toEqual(constant);
    expect(Object.keys(dark).filter((name) => !(name in light))).toEqual([]);
  });

  it('o escuro só vale em tela, para a impressão sair sempre clara', () => {
    expect(theme).toMatch(/@media screen \{\s*\.dark \{\s*color-scheme: dark;/);
    expect(theme.match(/\.dark\b/g)).toHaveLength(1);
  });

  it('não há token sem uso', () => {
    const everything = files.map((file) => (file === 'theme.css' ? theme.replace(/--color-.*/g, '') : read(file))).join('\n');
    const unused = Object.keys(light).filter((name) => !new RegExp(`var\\(--${name}\\)|(?:^|[\\s"'\`:!])(?:[a-z]+-)+${name}(?![\\w-])`, 'm').test(everything));
    expect(unused).toEqual([]);
  });
});

/** Cor fixa de propósito: não é cor da interface. */
const fixedColors: Record<string, string> = {
  'theme.css': 'é onde as cores são definidas',
  'lib/theme.ts': 'cor da barra do navegador',
  'lib/clinicSite.ts': 'paletas do site público da clínica',
  'components/clinic-site/clinic-site.css': 'amostra do site público da clínica',
  'lib/imageFile.ts': 'fundo da foto em JPEG',
  'lib/signatureStamp.ts': 'tinta do carimbo no PDF',
  'components/signing/SignaturePadField.tsx': 'tinta da assinatura',
};
/** Ainda não convertidos ao modo escuro. Converteu, tire daqui; não acrescente. */
const pending = [
  'components/ContractSignatureHistory.tsx',
  'components/FollowupCard.tsx',
  'components/SchemaEditor.tsx',
  'components/contracts/ContractDialogs.tsx',
  'components/contracts/contracts.css',
  'components/patient/RecordTab.tsx',
  'components/whatsapp/ConfirmationsPanel.tsx',
  'components/whatsapp/WhatsAppConnectionPanel.tsx',
  'routes/_app/pacientes/$patientId/anamneses.$formId.tsx',
];

const files = readdirSync(src, { recursive: true, encoding: 'utf8' }).map((file) => file.replaceAll('\\', '/')).filter((file) => /\.(css|tsx?)$/.test(file) && !/\.test\.tsx?$/.test(file)).sort();
const palette = 'slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose';
const forbidden = [
  /(?<![\w&/])#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})\b/gi,
  /\b(?:bg|text|border|ring|fill|stroke|from|via|to|divide|outline|decoration|accent)-(?:white|black)\b/g,
  new RegExp(`\\b(?:bg|text|border|ring|fill|stroke|from|via|to|divide|outline|decoration|accent)-(?:${palette})-\\d{2,3}\\b`, 'g'),
  /(?<=["'`\s])dark:[\w[-]+/g,
];
const violations = (file: string) => { const text = withoutComments(read(file)); return forbidden.flatMap((rule) => text.match(rule) ?? []); };

it('cores novas usam os tokens de theme.css', () => {
  const found = files.filter((file) => !(file in fixedColors) && !pending.includes(file)).flatMap((file) => violations(file).map((color) => `${file}: ${color}`));
  expect(found, 'Use um token de src/theme.css (a lista está no topo do arquivo).').toEqual([]);
});
