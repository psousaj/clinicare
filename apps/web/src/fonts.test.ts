import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = join(import.meta.dirname, '..'), read = (path: string) => readFileSync(join(root, path), 'utf8');
const sources = (readdirSync(join(root, 'src'), { recursive: true }) as string[]).filter((file) => /\.(css|tsx?)$/.test(file) && !/\.test\.tsx?$/.test(file));
const stylesheet = () => read('src/fonts.css');
const urls = () => [...stylesheet().matchAll(/url\(['"]?([^'")]+)/g)].map((match) => match[1]!);

describe('fontes do próprio sistema', () => {
  it('nenhuma tela aponta para o Google', () => {
    const outside = /fonts\.(googleapis|gstatic)\.com/;
    expect(['index.html', ...sources.map((file) => `src/${file}`)].filter((file) => outside.test(read(file)))).toEqual([]);
  });

  it('cada arquivo citado existe em `public`, é woff2 e vem com a licença', () => {
    expect(urls()).toHaveLength(4);
    for (const url of urls()) expect(readFileSync(join(root, 'public', url)).subarray(0, 4).toString('latin1'), url).toBe('wOF2');
    for (const family of ['dm-sans', 'manrope']) expect(read(`public/fonts/${family}-OFL.txt`)).toContain('SIL Open Font License, Version 1.1');
  });

  it('a página adianta só os dois arquivos do português', () => {
    const preloads = [...read('index.html').matchAll(/<link rel="preload" href="([^"]+)" as="font" type="font\/woff2" crossorigin/g)].map((match) => match[1]!);
    expect(preloads).toHaveLength(2);
    for (const url of preloads) { expect(urls()).toContain(url); expect(url).not.toContain('latin-ext'); expect(existsSync(join(root, 'public', url))).toBe(true); }
  });
});
