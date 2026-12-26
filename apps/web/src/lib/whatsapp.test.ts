import { afterEach, describe, expect, it, vi } from 'vitest';
import { fullDate, spokenDate, timeIn } from './civilDate';
import { connectedPhone, firstName, messageAmount, phoneProblem, reserveTab } from './whatsapp';

afterEach(() => vi.restoreAllMocks());

describe('mensagens de WhatsApp', () => {
  it('mostra o número conectado como as pessoas leem, com ou sem o nono dígito', () => {
    expect(connectedPhone('5585912345678')).toBe('(85) 91234-5678');
    expect(connectedPhone('558591234567')).toBe('(85) 9123-4567');
    expect(connectedPhone('351912345678')).toBe('+351912345678');
  });

  it('fala a data como a clínica fala, sem depender do fuso do aparelho', () => {
    expect(spokenDate('2026-12-28')).toBe('segunda, 28 de dezembro');
    expect(spokenDate('2027-01-02')).toBe('sábado, 2 de janeiro');
    expect(fullDate('2026-12-28')).toBe('segunda-feira, 28 de dezembro');
    expect(timeIn('2026-12-28T12:30:00.000Z', 'America/Sao_Paulo')).toBe('09:30');
    expect(timeIn('2026-12-28T12:30:00.000Z', 'America/Manaus')).toBe('08:30');
  });

  it('explica o telefone que não serve', () => {
    expect(phoneProblem('(85) 91234-5678')).toBeNull();
    expect(phoneProblem(null)).toMatch(/Sem telefone/);
    expect(phoneProblem('1234')).toMatch(/Confira o DDD/);
  });

  it('usa o primeiro nome e um valor sem espaço inseparável', () => {
    expect(firstName('  Marina Alves ')).toBe('Marina');
    expect(messageAmount(123456)).toBe('R$ 1.234,56');
  });

  it('reserva a aba no clique, corta o vínculo e avisa quando foi barrada ou fechada', () => {
    const replace = vi.fn(), close = vi.fn();
    const tab = { opener: window as Window | null, closed: false, document: document.implementation.createHTMLDocument(), location: { replace }, close };
    const open = vi.spyOn(window, 'open').mockReturnValue(tab as unknown as Window);
    const reserved = reserveTab('Preparando…');
    expect(open).toHaveBeenCalledWith('', '_blank');
    expect(tab.opener).toBeNull();
    expect(tab.document.body.textContent).toBe('Preparando…');
    expect(reserved.go('https://wa.me/55')).toBe(true);
    expect(replace).toHaveBeenCalledWith('https://wa.me/55');
    tab.closed = true;
    expect(reserved.go('https://wa.me/55')).toBe(false);
    open.mockReturnValue(null);
    expect(reserveTab('…').go('https://wa.me/55')).toBe(false);
  });
});
