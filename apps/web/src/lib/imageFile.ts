/**
 * Preparo de logo e foto no navegador (spec B2). O arquivo escolhido nunca sai do aparelho: ele é aberto, desenhado em
 * canvas e o que se envia é o resultado, sem EXIF, localização ou qualquer outro metadado do original.
 */
export const IMAGE_ACCEPT = 'image/png,image/jpeg,image/webp';
export const PHOTO_SIDE = 512;
export const LOGO_MAX_SIDE = 1024;
export const SITE_PHOTO_MAX_SIDE = 1600;
/** Limite da API para o arquivo enviado. */
export const MAX_UPLOAD_BYTES = 2_000_000;
/** Acima disto a página nem abre o arquivo: decodificar custaria memória demais num celular. */
const MAX_SOURCE_BYTES = 40_000_000;
const MAX_SOURCE_PIXELS = 50_000_000;
/** Lado da cópia de trabalho: sobra para recortar 512 px com zoom e é leve para arrastar. */
const WORKING_SIDE = 2048;
const HEADER_BYTES = 1 << 20;

/** Recusa com texto pronto para mostrar à pessoa. */
export class ImageFileError extends Error {
  constructor(message: string, readonly reason?: 'heic') { super(message); }
}

type Size = { width: number; height: number };
const FORMATS_HINT = 'Escolha uma imagem PNG, JPEG ou WebP.';
const unreadable = () => new ImageFileError(`Não foi possível abrir este arquivo. Ele pode estar incompleto ou corrompido. ${FORMATS_HINT}`);

const text = (bytes: Uint8Array, start: number, length: number) => String.fromCharCode(...bytes.subarray(start, start + length));

function jpegSize(bytes: Uint8Array, view: DataView): Size | null {
  for (let offset = 2; offset + 9 <= bytes.length;) {
    if (bytes[offset] !== 0xff) return null;
    const marker = bytes[offset + 1]!;
    if (marker === 0xff) { offset += 1; continue; }
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) return { height: view.getUint16(offset + 5), width: view.getUint16(offset + 7) };
    offset += 2 + view.getUint16(offset + 2);
  }
  return null;
}

function webpSize(bytes: Uint8Array, view: DataView): Size | null {
  if (bytes.length < 30) return null;
  const kind = text(bytes, 12, 4);
  if (kind === 'VP8X') return { width: 1 + (view.getUint32(24, true) & 0xffffff), height: 1 + (view.getUint32(26, true) >>> 8) };
  if (kind === 'VP8 ') return { width: view.getUint16(26, true) & 0x3fff, height: view.getUint16(28, true) & 0x3fff };
  if (kind !== 'VP8L') return null;
  const bits = view.getUint32(21, true);
  return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
}

/** Formato e tamanho pelo conteúdo, antes de decodificar: extensão e tipo declarados podem mentir. */
export function readImageHeader(bytes: Uint8Array): { format: 'png' | 'jpeg' | 'webp'; size: Size | null } | { format: 'heic' | 'svg' | 'other' } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length >= 24 && text(bytes, 1, 3) === 'PNG') return { format: 'png', size: { width: view.getUint32(16), height: view.getUint32(20) } };
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return { format: 'jpeg', size: jpegSize(bytes, view) };
  if (text(bytes, 0, 4) === 'RIFF' && text(bytes, 8, 4) === 'WEBP') return { format: 'webp', size: webpSize(bytes, view) };
  if (text(bytes, 4, 4) === 'ftyp' && /hei|hev|mif1|msf1/.test(text(bytes, 8, 24))) return { format: 'heic' };
  return { format: /<svg[\s>]/i.test(new TextDecoder().decode(bytes.subarray(0, 4096))) ? 'svg' : 'other' };
}

function blankCanvas(width: number, height: number) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  if (!context) throw new ImageFileError('Este navegador não conseguiu preparar a imagem. Tente em outro navegador.');
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = 'high';
  return { canvas, context };
}

/** Cópia que cabe em `side`, mantendo proporção e transparência (ou sobre `background`). Nunca amplia. */
function scaledCopy(source: CanvasImageSource & Size, side: number, background?: string) {
  const scale = Math.min(1, side / Math.max(source.width, source.height));
  const width = Math.max(1, Math.round(source.width * scale)), height = Math.max(1, Math.round(source.height * scale));
  const { canvas, context } = blankCanvas(width, height);
  if (background) { context.fillStyle = background; context.fillRect(0, 0, width, height); }
  context.drawImage(source, 0, 0, width, height);
  return canvas;
}

/** Abre o arquivo escolhido como uma cópia de trabalho em canvas, já na orientação certa. */
export async function openImage(file: Blob): Promise<HTMLCanvasElement> {
  if (file.size > MAX_SOURCE_BYTES) throw new ImageFileError(`Este arquivo é grande demais para abrir aqui. Escolha uma imagem de até ${MAX_SOURCE_BYTES / 1_000_000} MB.`);
  let header = readImageHeader(new Uint8Array(await file.slice(0, HEADER_BYTES).arrayBuffer()));
  // Raro: metadados maiores que o trecho lido empurram as dimensões para frente.
  if ('size' in header && !header.size && file.size > HEADER_BYTES) header = readImageHeader(new Uint8Array(await file.arrayBuffer()));
  if (header.format === 'svg') throw new ImageFileError('Arquivos SVG não são aceitos. Exporte a imagem em PNG, que também mantém a transparência.');
  if (header.format === 'heic') throw new ImageFileError('Fotos HEIC, o formato do iPhone, não são aceitas aqui. Converta para JPEG ou use uma captura de tela da foto.', 'heic');
  if (!('size' in header)) throw new ImageFileError(`Este arquivo não é uma imagem aceita. ${FORMATS_HINT}`);
  if (!header.size?.width || !header.size.height) throw unreadable();
  const { width, height } = header.size;
  if (width * height > MAX_SOURCE_PIXELS) throw new ImageFileError(`Esta imagem tem ${width} × ${height} pixels e é grande demais para abrir aqui. Reduza para no máximo 50 megapixels.`);
  let bitmap: ImageBitmap;
  try {
    // Decodifica fora da linha principal; `from-image` gira a foto conforme o EXIF.
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    throw unreadable();
  }
  try {
    return scaledCopy(bitmap, WORKING_SIDE);
  } finally {
    bitmap.close();
  }
}

/** Recorte quadrado em pixels da cópia de trabalho: centro e zoom (1 = o maior quadrado que cabe). */
export type Crop = { x: number; y: number; zoom: number };
export const MAX_ZOOM = 4;
export const cropSide = ({ width, height }: Size, zoom: number) => Math.min(width, height) / zoom;

const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max);
/** Mantém o quadrado dentro da imagem, para a foto nunca sair com borda vazia. */
export function clampCrop(size: Size, crop: Crop): Crop {
  const zoom = clamp(crop.zoom, 1, MAX_ZOOM), half = cropSide(size, zoom) / 2;
  return { zoom, x: clamp(crop.x, half, size.width - half), y: clamp(crop.y, half, size.height - half) };
}
export const centeredCrop = ({ width, height }: Size): Crop => ({ x: width / 2, y: height / 2, zoom: 1 });

/** Desenha o recorte no canvas inteiro. A prévia e o arquivo final usam esta mesma função. */
export function drawCrop(target: HTMLCanvasElement, source: HTMLCanvasElement, crop: Crop) {
  const context = target.getContext('2d');
  if (!context) return;
  const side = cropSide(source, crop.zoom);
  context.imageSmoothingQuality = 'high';
  // Foto com transparência ganha fundo branco: as iniciais nunca aparecem por trás.
  context.fillStyle = '#fff';
  context.fillRect(0, 0, target.width, target.height);
  context.drawImage(source, crop.x - side / 2, crop.y - side / 2, side, side, 0, 0, target.width, target.height);
}

/** WebP, ou PNG quando o navegador não grava WebP (a especificação do canvas manda cair para PNG). */
const encode = (canvas: HTMLCanvasElement, quality: number) => new Promise<Blob>((resolve, reject) => {
  canvas.toBlob((blob) => blob && ['image/webp', 'image/png'].includes(blob.type) ? resolve(blob) : reject(new ImageFileError('Este navegador não conseguiu preparar a imagem. Tente em outro navegador.')), 'image/webp', quality);
});

export async function exportPhoto(source: HTMLCanvasElement, crop: Crop): Promise<Blob> {
  const { canvas } = blankCanvas(PHOTO_SIDE, PHOTO_SIDE);
  drawCrop(canvas, source, crop);
  return encode(canvas, 0.9);
}

/** Logo inteira, sem recorte. Reduz mais só se passar do limite da API (PNG muito detalhado). */
export async function exportLogo(source: HTMLCanvasElement): Promise<Blob> {
  for (let side = LOGO_MAX_SIDE; ; side = Math.round(side * 0.75)) {
    const blob = await encode(scaledCopy(source, side), 0.95);
    if (blob.size <= MAX_UPLOAD_BYTES) return blob;
  }
}

/** Foto do site da clínica: JPEG, que todo navegador grava e a prévia do link no WhatsApp entende. */
export async function exportSitePhoto(source: HTMLCanvasElement): Promise<Blob> {
  for (let side = SITE_PHOTO_MAX_SIDE; ; side = Math.round(side * 0.75)) {
    const canvas = scaledCopy(source, side, '#fff');
    const blob = await new Promise<Blob | null>((resolve) => { canvas.toBlob(resolve, 'image/jpeg', 0.85); });
    if (blob?.type !== 'image/jpeg') throw new ImageFileError('Este navegador não conseguiu preparar a imagem. Tente em outro navegador.');
    if (blob.size <= MAX_UPLOAD_BYTES) return blob;
  }
}
