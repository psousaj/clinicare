import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { THEME_COLORS } from './lib/theme';

const publicFile = (path: string) => readFileSync(`${import.meta.dirname}/../public${path}`);
const pngSize = (path: string) => { const png = publicFile(path); return `${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`; };
const page = new DOMParser().parseFromString(readFileSync(`${import.meta.dirname}/../index.html`, 'utf8'), 'text/html');
const href = (selector: string) => page.querySelector(selector)!.getAttribute('href')!;

it('os ícones do app existem no tamanho declarado', () => {
  expect(publicFile(href('link[rel="icon"][type="image/svg+xml"]')).toString()).toContain('viewBox="0 0 32 32"');
  expect(pngSize(href('link[rel="icon"][sizes="32x32"]'))).toBe('32x32');
  expect(pngSize(href('link[rel="apple-touch-icon"]'))).toBe('180x180');
  const manifest = JSON.parse(publicFile(href('link[rel="manifest"]')).toString()) as { name: string; theme_color: string; icons: { src: string; sizes: string }[] };
  expect(manifest).toMatchObject({ name: 'Clínicare', theme_color: THEME_COLORS.light });
  for (const icon of manifest.icons) expect(pngSize(icon.src)).toBe(icon.sizes);
});

it('não há favicon.ico na raiz: o navegador o usaria no site público da clínica sem logo', () => {
  expect(() => publicFile('/favicon.ico')).toThrow();
});
