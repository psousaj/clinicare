import { describe, expect, it } from 'bun:test';
import { inspectImage, MAX_IMAGE_BYTES, stripImageMetadata } from './images';
import { gif, html, jpeg, png, svg, webp, webpAnimated, webpExtended, webpLossless } from './image-fixtures';

const rejection = (bytes: Uint8Array) => {
  const result = inspectImage(bytes);
  return 'rejection' in result ? result.rejection : null;
};

describe('detector de logo e foto', () => {
  it('lê o formato e as dimensões do conteúdo', () => {
    expect(inspectImage(png(512, 333))).toEqual({ type: 'image/png', extension: 'png', width: 512, height: 333 });
    expect(inspectImage(jpeg(640, 480))).toEqual({ type: 'image/jpeg', extension: 'jpg', width: 640, height: 480 });
    for (const make of [webp, webpLossless, webpExtended]) {
      expect(inspectImage(make(1024, 768))).toEqual({ type: 'image/webp', extension: 'webp', width: 1024, height: 768 });
    }
  });

  it('recusa SVG, GIF, HTML e o que só tem parte da assinatura', () => {
    for (const bytes of [svg(), gif(), html(), Uint8Array.from([0x89, 0x50]), new TextEncoder().encode('RIFF0000WAVE')]) {
      expect(rejection(bytes)).toBe('IMAGE_UNSUPPORTED');
    }
    expect(rejection(new Uint8Array())).toBe('IMAGE_INVALID');
  });

  it('recusa arquivo truncado em qualquer ponto', () => {
    for (const bytes of [png(), jpeg(), webp(), webpLossless(), webpExtended()]) {
      // A partir da assinatura completa, todo prefixo é inválido.
      for (let length = 12; length < bytes.length; length += 1) expect(rejection(bytes.subarray(0, length))).toBe('IMAGE_INVALID');
    }
  });

  it('recusa estrutura que não fecha', () => {
    const withoutData = png().filter((_, index, all) => index < 33 || index >= all.length - 12);
    expect(rejection(withoutData)).toBe('IMAGE_INVALID');
    expect(rejection(Uint8Array.from([...png(), ...html()]))).toBe('IMAGE_INVALID');
    expect(rejection(Uint8Array.from([...webp(), 0]))).toBe('IMAGE_INVALID');
    expect(rejection(Uint8Array.from([0xff, 0xd8, 0xff, 0xd9]))).toBe('IMAGE_INVALID');
    expect(rejection(png(0, 16))).toBe('IMAGE_INVALID');
    expect(rejection(webpAnimated())).toBe('IMAGE_INVALID');
    expect(rejection(webpExtended(16, 16, 4000, 4000))).toBe('IMAGE_INVALID');
  });

  it('limita cada lado a 2048 px', () => {
    for (const make of [png, jpeg, webp, webpLossless, webpExtended]) {
      expect(rejection(make(2048, 2048))).toBeNull();
      expect(rejection(make(2049, 16))).toBe('IMAGE_DIMENSIONS_EXCEEDED');
      expect(rejection(make(16, 2049))).toBe('IMAGE_DIMENSIONS_EXCEEDED');
    }
  });

  it('limita o arquivo a 2 MB', () => {
    const overhead = png(16, 16, 1).length - 1;
    expect(rejection(png(16, 16, MAX_IMAGE_BYTES - overhead))).toBeNull();
    expect(rejection(png(16, 16, MAX_IMAGE_BYTES - overhead + 1))).toBe('IMAGE_TOO_LARGE');
  });
});

describe('metadados', () => {
  const bytes = (...parts: Array<number[] | Uint8Array | string>) => Uint8Array.from(parts.flatMap((part) => [...(typeof part === 'string' ? Buffer.from(part, 'latin1') : part)]));
  const text = (value: Uint8Array) => Buffer.from(value).toString('latin1');
  const strip = (input: Uint8Array) => {
    const info = inspectImage(input);
    if ('rejection' in info) throw new Error(info.rejection);
    const output = stripImageMetadata(input, info.type)!;
    expect(inspectImage(output)).toEqual(info);
    expect(text(output)).not.toContain('SEGREDO');
    return output;
  };
  const chunk = (type: string, data: string) => bytes([0, 0, 0, data.length], type, data, [0, 0, 0, 0]);

  it('arquivo sem metadados passa intacto', () => {
    for (const input of [png(), jpeg(), webp(), webpLossless(), webpExtended()]) {
      const output = strip(input);
      expect(output.length).toBe(input.length);
    }
  });

  it('PNG: tira EXIF, texto, data e bloco privado', () => {
    const clean = png();
    const head = clean.subarray(0, 33);
    const dirty = bytes(head, chunk('eXIf', 'SEGREDO'), chunk('tEXt', 'SEGREDO'), chunk('iTXt', 'SEGREDO'), chunk('prVt', 'SEGREDO'), clean.subarray(33));
    expect(strip(dirty)).toEqual(clean);
  });

  it('JPEG: tira EXIF, XMP, comentário e a segunda imagem anexada', () => {
    const clean = jpeg();
    const segment = (marker: number, data: string) => bytes([0xff, marker, 0, data.length + 2], data);
    const dirty = bytes(clean.subarray(0, 2), segment(0xe1, 'Exif\0\0SEGREDO'), segment(0xfe, 'SEGREDO'), segment(0xed, 'SEGREDO'), clean.subarray(2), segment(0xe1, 'SEGREDO'), [0xff, 0xd9]);
    expect(strip(dirty)).toEqual(clean);
  });

  it('WebP: tira EXIF e XMP e apaga os avisos no cabeçalho', () => {
    const clean = webpExtended();
    const riffChunk = (type: string, data: string) => bytes(type, [data.length, 0, 0, 0], data, data.length % 2 ? [0] : []);
    const dirty = bytes(clean, riffChunk('EXIF', 'SEGREDO'), riffChunk('XMP ', 'SEGREDO'));
    new DataView(dirty.buffer).setUint32(4, dirty.length - 8, true);
    dirty[20] = dirty[20]! | 0x0c;
    expect(strip(dirty)).toEqual(clean);
  });
});
