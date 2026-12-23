import { describe, expect, test } from 'bun:test';
import { slugCandidates, slugProblem } from './slug';

describe('endereço do site', () => {
  test('3 a 40 caracteres, minúsculas, números e hífen sem sobras', () => {
    for (const slug of ['abc', 'estudio-aurora', 'a1-b2-c3', 'x'.repeat(40)]) expect(slugProblem(slug)).toBeNull();
    for (const slug of ['', 'ab', 'x'.repeat(41), '-aurora', 'aurora-', 'au--rora', 'Aurora', 'estúdio', 'au_rora', 'au rora', 'au.rora', 'aurora/x', 'aurora%20', 'abc\n']) {
      expect(slugProblem(slug)).toBe('invalid');
    }
  });

  test('rotas, marca e suporte são reservados', () => {
    for (const slug of ['admin', 'api', 'suporte', 'login', 'site-fonts', 'convite', 'clinicare', 'clinicare-oficial', 'suporte-clini-care', 'meuclinicare']) {
      expect(slugProblem(slug)).toBe('reserved');
    }
  });

  test('sugere a partir do nome, sem acento e sempre válido', () => {
    expect(slugCandidates('Estúdio Aurora & Cia.')[0]).toBe('estudio-aurora-cia');
    expect(slugCandidates('Estúdio Aurora')[1]).toBe('estudio-aurora-2');
    expect(slugCandidates('Jô')[0]).toBe('clinica-jo');
    expect(slugCandidates('Suporte')[0]).toBe('clinica-suporte');
    expect(slugCandidates('Clinicare Centro')[0]).toBe('clinica-2');
    expect(slugCandidates('✨✨')[0]).toBe('clinica-2');
    for (const name of ['Instituto de Dermatologia, Fisioterapia Dermatofuncional e Estética', 'a'.repeat(39) + ' b', '', 'Clínica']) {
      const candidates = slugCandidates(name);
      expect(candidates.length).toBeGreaterThan(5);
      for (const candidate of candidates) expect(slugProblem(candidate)).toBeNull();
    }
  });
});
