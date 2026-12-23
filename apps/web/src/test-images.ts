// Arquivos de imagem mínimos e um canvas falso: o jsdom não desenha nem decodifica. A imagem de verdade é conferida no navegador.
import { vi } from 'vitest';

export function pngBytes(width: number, height: number) {
  const bytes = new Uint8Array(33);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  const view = new DataView(bytes.buffer);
  view.setUint32(16, width);
  view.setUint32(20, height);
  return bytes;
}
export const pngFile = (width: number, height: number, name = 'imagem.png') => new File([pngBytes(width, height)], name, { type: 'image/png' });

/** JPEG com um bloco EXIF antes das dimensões, como sai da câmera. */
export function jpegFile(width: number, height: number, name = 'foto.jpg') {
  const exif = [...'Exif\0\0GPS-SECRETO'].map((char) => char.charCodeAt(0));
  const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe1, 0, exif.length + 2, ...exif, 0xff, 0xc0, 0, 17, 8, height >> 8, height & 255, width >> 8, width & 255, 3, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0xff, 0xd9]);
  return new File([bytes], name, { type: 'image/jpeg' });
}

export function stubCanvas() {
  const context = { drawImage: vi.fn(), fillRect: vi.fn(), fillStyle: '', imageSmoothingEnabled: true, imageSmoothingQuality: 'low', getImageData: () => ({ data: new Uint8ClampedArray(4).fill(255), width: 1, height: 1 }) };
  const close = vi.fn();
  const stub = {
    context, close,
    /** Tamanho depois de girar conforme o EXIF. */
    decoded: { width: 1200, height: 900 },
    type: 'image/webp',
    /** Tamanho em bytes de cada exportação, em ordem. */
    sizes: [] as number[],
    encoded: [] as Array<{ width: number; height: number }>,
    decode: vi.fn(async (_file: Blob, _options?: ImageBitmapOptions) => ({ ...stub.decoded, close })),
  };
  vi.stubGlobal('createImageBitmap', stub.decode);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context as never);
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (this: HTMLCanvasElement, callback) {
    stub.encoded.push({ width: this.width, height: this.height });
    callback(new Blob([new Uint8Array(stub.sizes.shift() ?? 12)], { type: stub.type }));
  });
  return stub;
}
