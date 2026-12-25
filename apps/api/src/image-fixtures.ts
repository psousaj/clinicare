// Arquivos de imagem mínimos, montados byte a byte, para os testes do detector e das rotas de logo e foto.
const bytes = (...parts: Array<number[] | Uint8Array | string>) =>
  Uint8Array.from(parts.flatMap((part) => [...(typeof part === 'string' ? Buffer.from(part, 'latin1') : part)]));
const be16 = (value: number) => [(value >>> 8) & 0xff, value & 0xff];
const be32 = (value: number) => [...be16(value >>> 16), ...be16(value & 0xffff)];
const le16 = (value: number) => [value & 0xff, (value >>> 8) & 0xff];
const le24 = (value: number) => [...le16(value & 0xffff), (value >>> 16) & 0xff];
const le32 = (value: number) => [...le16(value & 0xffff), ...le16(value >>> 16)];

const pngChunk = (type: string, data: number[]) => [...be32(data.length), ...Buffer.from(type, 'latin1'), ...data, 0, 0, 0, 0];

export const png = (width = 16, height = 16, filler = 0) => bytes(
  [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
  pngChunk('IHDR', [...be32(width), ...be32(height), 8, 6, 0, 0, 0]),
  pngChunk('IDAT', [0x78, 0x9c, 0x63, 0x00, 0x00]),
  ...(filler ? [bytes(be32(filler), 'teXt', new Uint8Array(filler), [0, 0, 0, 0])] : []),
  pngChunk('IEND', []),
);

export const jpeg = (width = 16, height = 16) => bytes(
  [0xff, 0xd8],
  [0xff, 0xe0, ...be16(16)], 'JFIF', [0, 1, 1, 0, 0, 1, 0, 1, 0, 0],
  [0xff, 0xc0, ...be16(11), 8, ...be16(height), ...be16(width), 1, 1, 0x11, 0],
  [0xff, 0xda, ...be16(8), 1, 1, 0, 0, 63, 0],
  [0x12, 0x34, 0x56],
  [0xff, 0xd9],
);

const riffChunk = (type: string, data: number[]) => [...Buffer.from(type, 'latin1'), ...le32(data.length), ...data, ...(data.length % 2 ? [0] : [])];
const riff = (...chunks: number[][]) => {
  const body = chunks.flat();
  return bytes('RIFF', le32(body.length + 4), 'WEBP', body);
};
const vp8 = (width: number, height: number) => riffChunk('VP8 ', [0x10, 0x00, 0x00, 0x9d, 0x01, 0x2a, ...le16(width), ...le16(height), 0x00]);
const vp8l = (width: number, height: number) => riffChunk('VP8L', [0x2f, ...le32(((height - 1) << 14) | (width - 1)), 0x00]);
const vp8x = (width: number, height: number) => riffChunk('VP8X', [0x10, 0, 0, 0, ...le24(width - 1), ...le24(height - 1)]);

export const webp = (width = 16, height = 16) => riff(vp8(width, height));
export const webpLossless = (width = 16, height = 16) => riff(vp8l(width, height));
/** Formato estendido (transparência, perfil de cor): tela declarada e quadro, que podem divergir de propósito. */
export const webpExtended = (width = 16, height = 16, frameWidth = width, frameHeight = height) => riff(vp8x(width, height), vp8(frameWidth, frameHeight));
export const webpAnimated = () => riff(vp8x(16, 16), riffChunk('ANMF', new Array<number>(16).fill(0)));

export const svg = () => bytes('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
export const gif = () => bytes('GIF89a', le16(1), le16(1), [0, 0, 0, 0x3b]);
export const html = () => bytes('<!doctype html><script>alert(1)</script>');
