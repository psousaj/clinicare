import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { centeredCrop, clampCrop, cropSide, exportLogo, exportPhoto, exportSitePhoto, openImage, readImageHeader } from './imageFile';
import { jpegFile, pngBytes, pngFile, stubCanvas } from '../test-images';

const bytes = (...parts: Array<string | number[]>) => new Uint8Array(parts.flatMap((part) => typeof part === 'string' ? [...part].map((char) => char.charCodeAt(0)) : part));
const fileOf = (content: Uint8Array, name: string, type = '') => new File([content as Uint8Array<ArrayBuffer>], name, { type });

let canvas: ReturnType<typeof stubCanvas>;
beforeEach(() => { canvas = stubCanvas(); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('formato e tamanho pelo conteúdo', () => {
  it('lê PNG, JPEG e os três tipos de WebP', async () => {
    expect(readImageHeader(pngBytes(640, 480))).toEqual({ format: 'png', size: { width: 640, height: 480 } });
    expect(readImageHeader(new Uint8Array(await jpegFile(4032, 3024).arrayBuffer()))).toEqual({ format: 'jpeg', size: { width: 4032, height: 3024 } });
    const riff = (kind: string, body: number[]) => bytes('RIFF', [0, 0, 0, 0], 'WEBP', kind, [0, 0, 0, 0], body, Array<number>(12).fill(0));
    expect(readImageHeader(riff('VP8X', [0, 0, 0, 0, 0x1f, 0x03, 0, 0x57, 0x02, 0]))).toEqual({ format: 'webp', size: { width: 800, height: 600 } });
    expect(readImageHeader(riff('VP8 ', [0, 0, 0, 0x9d, 1, 0x2a, 0x20, 0x03, 0x58, 0x02]))).toEqual({ format: 'webp', size: { width: 800, height: 600 } });
    const bits = 799 | (599 << 14);
    expect(readImageHeader(riff('VP8L', [0x2f, bits & 255, (bits >> 8) & 255, (bits >> 16) & 255, bits >>> 24]))).toEqual({ format: 'webp', size: { width: 800, height: 600 } });
  });
});

describe('abrir o arquivo escolhido', () => {
  it.each([
    ['SVG, mesmo com nome de PNG', fileOf(bytes('<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"></svg>'), 'logo.png', 'image/png'), /SVG não são aceitos/],
    ['HEIC', fileOf(bytes([0, 0, 0, 24], 'ftypheic', [0, 0, 0, 0], 'mif1heic'), 'IMG_1.HEIC'), /HEIC.*JPEG/],
    ['outro arquivo', fileOf(bytes('nada de imagem aqui'), 'foto.jpg', 'image/jpeg'), /não é uma imagem aceita/],
    ['JPEG cortado', fileOf(bytes([0xff, 0xd8, 0xff, 0xe0]), 'foto.jpg', 'image/jpeg'), /incompleto ou corrompido/],
    ['imagem gigante', pngFile(20_000, 20_000), /20000 × 20000 pixels/],
  ])('recusa %s antes de decodificar', async (_, file, message) => {
    await expect(openImage(file)).rejects.toThrow(message);
    expect(canvas.decode).not.toHaveBeenCalled();
  });

  it('recusa arquivo pesado sem ler o conteúdo', async () => {
    const file = pngFile(10, 10);
    Object.defineProperty(file, 'size', { value: 60_000_000 });
    const slice = vi.spyOn(file, 'slice');
    await expect(openImage(file)).rejects.toThrow(/até 40 MB/);
    expect(slice).not.toHaveBeenCalled();
  });

  it('avisa quando o navegador não consegue decodificar', async () => {
    canvas.decode.mockRejectedValue(new DOMException('x', 'InvalidStateError'));
    await expect(openImage(pngFile(10, 10))).rejects.toThrow(/Não foi possível abrir este arquivo/);
  });

  it('respeita a orientação do EXIF, reduz para trabalhar e libera a imagem original', async () => {
    // Deitada no arquivo, em pé depois de girada pelo navegador.
    canvas.decoded = { width: 3000, height: 4000 };
    const source = await openImage(jpegFile(4000, 3000));
    expect(canvas.decode).toHaveBeenCalledWith(expect.any(Blob), { imageOrientation: 'from-image' });
    expect([source.width, source.height]).toEqual([1536, 2048]);
    expect(canvas.close).toHaveBeenCalled();
  });
});

describe('recorte', () => {
  const size = { width: 1000, height: 600 };
  it('começa no centro e nunca sai da imagem', () => {
    expect(clampCrop(size, centeredCrop(size))).toEqual({ x: 500, y: 300, zoom: 1 });
    expect(clampCrop(size, { x: -50, y: 9999, zoom: 2 })).toEqual({ x: 150, y: 450, zoom: 2 });
    expect(clampCrop(size, { x: 500, y: 300, zoom: 99 }).zoom).toBe(4);
    expect(clampCrop(size, { x: 500, y: 300, zoom: 0.1 }).zoom).toBe(1);
    expect(cropSide(size, 2)).toBe(300);
  });
});

describe('arquivo enviado', () => {
  const sourceOf = (width: number, height: number) => Object.assign(document.createElement('canvas'), { width, height });
  it('a foto sai quadrada, com 512 px, só com o recorte', async () => {
    const source = sourceOf(1000, 600);
    const photo = await exportPhoto(source, { x: 400, y: 300, zoom: 2 });
    expect(photo.type).toBe('image/webp');
    expect(canvas.encoded).toEqual([{ width: 512, height: 512 }]);
    expect(canvas.context.drawImage).toHaveBeenCalledWith(source, 250, 150, 300, 300, 0, 0, 512, 512);
  });

  it('a logo mantém a proporção, sem fundo pintado, e não é ampliada', async () => {
    await exportLogo(sourceOf(2048, 512));
    await exportLogo(sourceOf(300, 90));
    expect(canvas.encoded).toEqual([{ width: 1024, height: 256 }, { width: 300, height: 90 }]);
    expect(canvas.context.fillRect).not.toHaveBeenCalled();
  });

  it('reduz a logo até caber em 2 MB', async () => {
    canvas.sizes = [3_000_000, 2_100_000, 900_000];
    const logo = await exportLogo(sourceOf(2048, 2048));
    expect(logo.size).toBe(900_000);
    expect(canvas.encoded.map(({ width }) => width)).toEqual([1024, 768, 576]);
  });

  it('a foto do site sai em JPEG, com até 1600 px, fundo branco e no limite de 2 MB', async () => {
    canvas.type = 'image/jpeg';
    canvas.sizes = [2_400_000, 900_000];
    expect((await exportSitePhoto(sourceOf(2048, 1536))).type).toBe('image/jpeg');
    expect(canvas.encoded).toEqual([{ width: 1600, height: 1200 }, { width: 1200, height: 900 }]);
    expect(canvas.context.fillStyle).toBe('#fff');
    canvas.type = 'image/png';
    await expect(exportSitePhoto(sourceOf(10, 10))).rejects.toThrow(/não conseguiu preparar/);
  });

  it('aceita o PNG de navegadores que não gravam WebP e recusa qualquer outro formato', async () => {
    canvas.type = 'image/png';
    expect((await exportLogo(sourceOf(10, 10))).type).toBe('image/png');
    canvas.type = 'image/bmp';
    await expect(exportLogo(sourceOf(10, 10))).rejects.toThrow(/não conseguiu preparar/);
  });
});
