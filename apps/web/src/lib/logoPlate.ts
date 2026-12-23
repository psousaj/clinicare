/**
 * Fundo em que uma logo com transparência continua legível. O que decide é o contorno: os pixels encostados na
 * transparência são os que somem quando têm a cor do fundo.
 */
export type LogoPlate = 'light' | 'dark' | 'mid';

const LUMINANCE = { light: 1, dark: 0.063 } as const; // #fff e #194d40, os mesmos de `.clinic-logo` no styles.css
const MIN_CONTRAST = 2.2;
const TOLERATED_LOSS = 0.15;
const OPAQUE = 77; // ~30% de alfa

const linear = (channel: number) => { const value = channel / 255; return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4; };
const contrast = (a: number, b: number) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);

export function plateFor({ data, width, height }: Pick<ImageData, 'data' | 'width' | 'height'>): LogoPlate {
  const transparent = (x: number, y: number) => x >= 0 && y >= 0 && x < width && y < height && data[(y * width + x) * 4 + 3]! < OPAQUE;
  let edges = 0, lostOnLight = 0, lostOnDark = 0;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const at = (y * width + x) * 4;
      if (data[at + 3]! < OPAQUE || !(transparent(x - 1, y) || transparent(x + 1, y) || transparent(x, y - 1) || transparent(x, y + 1))) continue;
      const luminance = 0.2126 * linear(data[at]!) + 0.7152 * linear(data[at + 1]!) + 0.0722 * linear(data[at + 2]!);
      edges += 1;
      if (contrast(luminance, LUMINANCE.light) < MIN_CONTRAST) lostOnLight += 1;
      if (contrast(luminance, LUMINANCE.dark) < MIN_CONTRAST) lostOnDark += 1;
    }
  }
  if (lostOnLight <= edges * TOLERATED_LOSS) return 'light';
  return lostOnDark <= edges * TOLERATED_LOSS ? 'dark' : 'mid';
}

const SAMPLE_SIDE = 200;
/** Mede a imagem já carregada. Se o navegador não deixar ler os pixels, fica o fundo claro. */
export function measurePlate(image: HTMLImageElement): LogoPlate {
  try {
    const scale = Math.min(1, SAMPLE_SIDE / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) return 'light';
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    return plateFor(context.getImageData(0, 0, canvas.width, canvas.height));
  } catch {
    return 'light';
  }
}
