import { describe, expect, it } from 'bun:test';
import { inspectImage, MAX_IMAGE_BYTES } from './images';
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
