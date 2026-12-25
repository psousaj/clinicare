import { describe, expect, it } from 'vitest';
import { plateFor } from './logoPlate';

type Pixel = [number, number, number, number];
const none: Pixel = [0, 0, 0, 0], white: Pixel = [255, 255, 255, 255], black: Pixel = [17, 17, 17, 255], yellow: Pixel = [255, 212, 0, 255], green: Pixel = [38, 120, 95, 255];
/** Cada linha é uma sequência de pixels. */
const image = (rows: Pixel[][]) => ({ data: new Uint8ClampedArray(rows.flat(2)), width: rows[0]!.length, height: rows.length });
const letters = (ink: Pixel) => image(Array.from({ length: 4 }, () => [none, ink, ink, none, ink, ink, none]));

describe('fundo da logo', () => {
  it('logo escura ou colorida fica no fundo claro', () => {
    expect(plateFor(letters(black))).toBe('light');
    expect(plateFor(letters(green))).toBe('light');
  });
  it('logo branca ou amarela com transparência vai para o fundo escuro', () => {
    expect(plateFor(letters(white))).toBe('dark');
    expect(plateFor(letters(yellow))).toBe('dark');
  });
  it('logo com partes brancas e pretas soltas usa o tom do meio', () => {
    expect(plateFor(image(Array.from({ length: 4 }, () => [none, black, none, white, none])))).toBe('mid');
  });
  it('branco cercado por cor não conta: o selo já dá contraste', () => {
    expect(plateFor(image([[none, none, none, none, none], [none, black, black, black, none], [none, black, white, black, none], [none, black, black, black, none], [none, none, none, none, none]]))).toBe('light');
  });
  it('imagem sem transparência traz o próprio fundo', () => {
    expect(plateFor(image([[white, white], [white, white]]))).toBe('light');
  });
});
