/**
 * Detector de logo e foto (spec B2): o formato e as dimensões saem do conteúdo do arquivo, nunca do
 * `Content-Type`. Confere a estrutura do contêiner para recusar arquivo truncado; não decodifica os pixels.
 */
export const MAX_IMAGE_BYTES = 2_000_000;
export const MAX_IMAGE_SIDE = 2048;

export type ImageInfo = { type: 'image/png' | 'image/jpeg' | 'image/webp'; extension: 'png' | 'jpg' | 'webp'; width: number; height: number };
export type ImageRejection = 'IMAGE_TOO_LARGE' | 'IMAGE_UNSUPPORTED' | 'IMAGE_INVALID' | 'IMAGE_DIMENSIONS_EXCEEDED';

type Size = { width: number; height: number };
type Reader = (bytes: Uint8Array, view: DataView) => Size | null;

const ascii = (bytes: Uint8Array, offset: number, length: number) => String.fromCharCode(...bytes.subarray(offset, offset + length));
const startsWith = (bytes: Uint8Array, signature: number[]) => signature.every((byte, index) => bytes[index] === byte);

/** Blocos `tamanho, tipo, dados, CRC`: começa em IHDR, tem IDAT e termina exatamente em IEND. */
const readPng: Reader = (bytes, view) => {
  let size: Size | null = null;
  let hasData = false;
  for (let offset = 8; offset + 12 <= bytes.length;) {
    const length = view.getUint32(offset);
    const type = ascii(bytes, offset + 4, 4);
    const end = offset + 12 + length;
    if (end > bytes.length) return null;
    if (offset === 8) {
      if (type !== 'IHDR' || length !== 13) return null;
      size = { width: view.getUint32(16), height: view.getUint32(20) };
    }
    if (type === 'IDAT') hasData = true;
    if (type === 'IEND') return hasData && end === bytes.length ? size : null;
    offset = end;
  }
  return null;
};

/** Segmentos até o início da varredura (SOS), com um quadro (SOF) antes dela e o fim de imagem no último par de bytes. */
const readJpeg: Reader = (bytes, view) => {
  if (bytes.at(-2) !== 0xff || bytes.at(-1) !== 0xd9) return null;
  let size: Size | null = null;
  for (let offset = 2; offset + 4 <= bytes.length;) {
    if (bytes[offset] !== 0xff) return null;
    const marker = bytes[offset + 1]!;
    if (marker === 0xff) { offset += 1; continue; } // preenchimento
    // Marcadores sem tamanho não aparecem antes da varredura.
    if (marker <= 0x01 || (marker >= 0xd0 && marker <= 0xd9)) return null;
    const length = view.getUint16(offset + 2);
    const end = offset + 2 + length;
    if (length < 2 || end > bytes.length) return null;
    // SOF0–SOF15, menos DHT (C4), JPG (C8) e DAC (CC).
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      if (size || length < 8) return null;
      size = { height: view.getUint16(offset + 5), width: view.getUint16(offset + 7) };
    }
    if (marker === 0xda) return end < bytes.length - 2 ? size : null;
    offset = end;
  }
  return null;
};

/** RIFF com o tamanho exato do arquivo e um quadro VP8 ou VP8L. WebP animado fica de fora. */
const readWebp: Reader = (bytes, view) => {
  if (bytes.length < 20 || view.getUint32(4, true) + 8 !== bytes.length) return null;
  const uint24 = (offset: number) => view.getUint16(offset, true) + (bytes[offset + 2]! << 16);
  let canvas: Size | null = null;
  let frame: Size | null = null;
  let offset = 12;
  while (offset + 8 <= bytes.length) {
    const type = ascii(bytes, offset, 4);
    const length = view.getUint32(offset + 4, true);
    const data = offset + 8;
    if (data + length > bytes.length) return null;
    if (type === 'VP8X') {
      if (offset !== 12 || length < 10) return null;
      canvas = { width: uint24(data + 4) + 1, height: uint24(data + 7) + 1 };
    } else if (type === 'VP8 ') {
      if (frame || length < 10 || bytes[data + 3] !== 0x9d || bytes[data + 4] !== 0x01 || bytes[data + 5] !== 0x2a) return null;
      frame = { width: view.getUint16(data + 6, true) & 0x3fff, height: view.getUint16(data + 8, true) & 0x3fff };
    } else if (type === 'VP8L') {
      if (frame || length < 5 || bytes[data] !== 0x2f) return null;
      const bits = view.getUint32(data + 1, true);
      frame = { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
    }
    offset = data + length + (length % 2);
  }
  if (offset !== bytes.length || !frame) return null;
  // A tela declarada tem de ser a do quadro: senão o limite de dimensões não valeria.
  return canvas && (canvas.width !== frame.width || canvas.height !== frame.height) ? null : frame;
};

const FORMATS: Array<{ type: ImageInfo['type']; extension: ImageInfo['extension']; matches: (bytes: Uint8Array) => boolean; read: Reader }> = [
  { type: 'image/png', extension: 'png', matches: (bytes) => startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), read: readPng },
  { type: 'image/jpeg', extension: 'jpg', matches: (bytes) => startsWith(bytes, [0xff, 0xd8, 0xff]), read: readJpeg },
  { type: 'image/webp', extension: 'webp', matches: (bytes) => ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 4) === 'WEBP', read: readWebp },
];

export function inspectImage(bytes: Uint8Array): ImageInfo | { rejection: ImageRejection } {
  if (bytes.length > MAX_IMAGE_BYTES) return { rejection: 'IMAGE_TOO_LARGE' };
  if (!bytes.length) return { rejection: 'IMAGE_INVALID' };
  const format = FORMATS.find((candidate) => candidate.matches(bytes));
  if (!format) return { rejection: 'IMAGE_UNSUPPORTED' };
  const size = format.read(bytes, new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength));
  if (!size?.width || !size.height) return { rejection: 'IMAGE_INVALID' };
  if (size.width > MAX_IMAGE_SIDE || size.height > MAX_IMAGE_SIDE) return { rejection: 'IMAGE_DIMENSIONS_EXCEEDED' };
  return { type: format.type, extension: format.extension, ...size };
}

// --- Metadados --------------------------------------------------------------------------------------------------

const concat = (parts: Uint8Array[]) => {
  const output = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let offset = 0;
  for (const part of parts) { output.set(part, offset); offset += part.length; }
  return output;
};

/** Blocos que desenham a imagem ou descrevem a cor. Fora daqui (EXIF, texto, data, blocos privados) é descartado. */
const PNG_KEPT = new Set(['IHDR', 'PLTE', 'IDAT', 'IEND', 'tRNS', 'cHRM', 'gAMA', 'iCCP', 'sBIT', 'sRGB', 'cICP', 'bKGD', 'pHYs', 'acTL', 'fcTL', 'fdAT']);

function stripPng(bytes: Uint8Array, view: DataView) {
  const parts = [bytes.subarray(0, 8)];
  for (let offset = 8; offset + 12 <= bytes.length;) {
    const end = offset + 12 + view.getUint32(offset);
    if (PNG_KEPT.has(ascii(bytes, offset + 4, 4))) parts.push(bytes.subarray(offset, end));
    offset = end;
  }
  return concat(parts);
}

/** JFIF (APP0), perfil de cor (APP2 ICC) e Adobe (APP14) são necessários; os outros APP e o comentário saem. */
function keptJpegSegment(bytes: Uint8Array, offset: number, marker: number) {
  if (marker === 0xfe) return false;
  if (marker < 0xe0 || marker > 0xef) return true;
  if (marker === 0xe0) return ascii(bytes, offset + 4, 5) === 'JFIF\0';
  if (marker === 0xe2) return ascii(bytes, offset + 4, 12) === 'ICC_PROFILE\0';
  return marker === 0xee;
}

/** Percorre até o primeiro fim de imagem: o que vem depois (segunda foto do celular, anexos) não vai junto. */
function stripJpeg(bytes: Uint8Array, view: DataView) {
  const parts = [bytes.subarray(0, 2)];
  let offset = 2;
  while (offset + 1 < bytes.length) {
    const marker = bytes[offset + 1]!;
    if (bytes[offset] !== 0xff) return null;
    if (marker === 0xff) { offset += 1; continue; }
    if (marker === 0xd9) return concat([...parts, bytes.subarray(offset, offset + 2)]);
    if (offset + 4 > bytes.length) return null;
    let end = offset + 2 + view.getUint16(offset + 2);
    if (end > bytes.length) return null;
    // Depois do cabeçalho da varredura vêm os dados comprimidos, até o próximo marcador que não seja de reinício.
    if (marker === 0xda) while (end + 1 < bytes.length && !(bytes[end] === 0xff && bytes[end + 1] !== 0x00 && (bytes[end + 1]! < 0xd0 || bytes[end + 1]! > 0xd7))) end += 1;
    if (keptJpegSegment(bytes, offset, marker)) parts.push(bytes.subarray(offset, end));
    offset = end;
  }
  return null;
}

const WEBP_KEPT = new Set(['VP8 ', 'VP8L', 'VP8X', 'ALPH', 'ICCP']);

function stripWebp(bytes: Uint8Array, view: DataView) {
  const parts: Uint8Array[] = [];
  for (let offset = 12; offset + 8 <= bytes.length;) {
    const type = ascii(bytes, offset, 4);
    const length = view.getUint32(offset + 4, true);
    const end = offset + 8 + length + (length % 2);
    if (WEBP_KEPT.has(type)) {
      const chunk = bytes.slice(offset, end);
      // Bits que anunciam EXIF (0x08) e XMP (0x04).
      if (type === 'VP8X') chunk[8] = chunk[8]! & ~0x0c;
      parts.push(chunk);
    }
    offset = end;
  }
  const output = concat([bytes.slice(0, 12), ...parts]);
  new DataView(output.buffer).setUint32(4, output.length - 8, true);
  return output;
}

/**
 * A mesma imagem, sem metadados (localização, aparelho, data, comentários). Recebe só o que `inspectImage` aceitou;
 * `null` quando a estrutura não permite separar os metadados com segurança. Não decodifica os pixels, então a
 * orientação gravada em EXIF se perde: o navegador já a aplica quando reprocessa a foto antes de enviar.
 */
export function stripImageMetadata(bytes: Uint8Array, type: ImageInfo['type']): Uint8Array | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return type === 'image/png' ? stripPng(bytes, view) : type === 'image/jpeg' ? stripJpeg(bytes, view) : stripWebp(bytes, view);
}
