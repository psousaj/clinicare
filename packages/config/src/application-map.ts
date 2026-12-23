/**
 * Regras do mapa de aplicações (spec L) que não dependem de banco nem de tela: listas aceitas, quantidade decimal,
 * totais e o lugar do ponto em palavras. As mesmas regras do editor do web: quem mudar uma, muda a outra.
 */
export const APPLICATION_VIEWS = ['face_front', 'face_right', 'face_left', 'body_front', 'body_back'] as const;
export type ApplicationView = (typeof APPLICATION_VIEWS)[number];
export const APPLICATION_UNITS = ['U', 'ml', 'mg', 'ampoule'] as const;
export type ApplicationUnit = (typeof APPLICATION_UNITS)[number];

/** `x` e `y` são inteiros de 0 a `APPLICATION_SCALE`, relativos à caixa do desenho, nunca pixels. */
export const APPLICATION_SCALE = 10_000;
export const APPLICATION_LIMITS = { points: 200, product: 120, lot: 60, note: 500 } as const;

export type ApplicationTotal = { product: string; unit: ApplicationUnit; quantity: string; points: number };

/** Mesmo produto apesar de maiúsculas, acentos e espaços. */
export const applicationProductKey = (name: string) => name.normalize('NFD').replace(/\p{M}/gu, '').replace(/\s+/g, '').toLowerCase();

/**
 * Quantidade em texto, decimal com ponto, até 6 inteiros e 3 casas e maior que zero, sem zeros sobrando; `null` se
 * não valer. Só texto: nunca passa por ponto flutuante.
 */
export function canonicalQuantity(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const match = /^(\d+)(?:\.(\d{1,3}))?$/.exec(value);
  if (!match) return null;
  const integer = match[1]!.replace(/^0+(?=\d)/, ''), decimals = (match[2] ?? '').replace(/0+$/, '');
  if (integer.length > 6 || (integer === '0' && !decimals)) return null;
  return decimals ? `${integer}.${decimals}` : integer;
}

function thousandths(quantity: string) {
  const canonical = canonicalQuantity(quantity);
  // Somar menos do que foi aplicado sem avisar seria pior do que falhar.
  if (!canonical) throw new RangeError('Quantidade fora do formato: decimal com até 3 casas, maior que zero.');
  const [integer, decimals = ''] = canonical.split('.');
  return BigInt(integer! + decimals.padEnd(3, '0'));
}

function fromThousandths(value: bigint) {
  const digits = value.toString().padStart(4, '0');
  const decimals = digits.slice(-3).replace(/0+$/, '');
  return digits.slice(0, -3) + (decimals && `.${decimals}`);
}

/** Total por produto e unidade, na ordem em que aparecem e com o nome do primeiro ponto. Unidades diferentes nunca se somam. */
export function applicationTotals(points: ReadonlyArray<{ product: string; quantity: string; unit: ApplicationUnit }>): ApplicationTotal[] {
  const groups = new Map<string, { product: string; unit: ApplicationUnit; sum: bigint; points: number }>();
  for (const { product, quantity, unit } of points) {
    const key = `${unit}|${applicationProductKey(product)}`;
    const group = groups.get(key) ?? { product: product.trim(), unit, sum: 0n, points: 0 };
    group.sum += thousandths(quantity);
    group.points += 1;
    groups.set(key, group);
  }
  return [...groups.values()].map(({ product, unit, sum, points }) => ({ product, unit, quantity: fromThousandths(sum), points }));
}

/** `4 U`, `0,5 ml`, `1 ampola`, `2 ampolas`. */
export function applicationAmount(quantity: string, unit: ApplicationUnit) {
  const name = unit === 'ampoule' ? (/^[01](?:\.|$)/.test(quantity) ? 'ampola' : 'ampolas') : unit;
  return `${quantity.replace('.', ',')} ${name}`;
}

export const APPLICATION_VIEW_NAMES: Record<ApplicationView, string> = {
  face_front: 'Rosto de frente', face_right: 'Perfil direito', face_left: 'Perfil esquerdo', body_front: 'Corpo de frente', body_back: 'Corpo de costas',
};

const MIDDLE = 100;
/**
 * Lado do ponto de vista do paciente: de frente, o direito dele fica à esquerda da imagem; de costas, à direita.
 * Perto do meio é `centro`. No perfil só há um lado.
 */
export function applicationSide(view: ApplicationView, x: number) {
  if (view === 'face_right') return 'lado direito do paciente';
  if (view === 'face_left') return 'lado esquerdo do paciente';
  if (Math.abs(x - APPLICATION_SCALE / 2) <= MIDDLE) return 'centro';
  const imageLeft = x < APPLICATION_SCALE / 2;
  return `lado ${imageLeft === (view !== 'body_back') ? 'direito' : 'esquerdo'} do paciente`;
}
