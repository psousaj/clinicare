import { readFileSync } from 'node:fs';
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppearancePanel } from '@/components/AppearancePanel';
import { currentTheme, setThemePreference, THEME_COLORS, THEME_KEY, themePreference, watchTheme } from './theme';

const html = readFileSync(`${import.meta.dirname}/../../index.html`, 'utf8');
const beforePaint = /<script>([\s\S]*?)<\/script>/.exec(html)![1]!;
const root = document.documentElement;
const meta = (name: string) => document.querySelector<HTMLMetaElement>(`meta[name="${name}"]`)!.content;
let system: { matches: boolean; listeners: Set<() => void> };
let stop: () => void;

function systemTurns(dark: boolean) {
  system.matches = dark;
  act(() => system.listeners.forEach((listener) => listener()));
}

beforeEach(() => {
  system = { matches: false, listeners: new Set() };
  vi.stubGlobal('matchMedia', () => ({
    get matches() { return system.matches; },
    addEventListener: (_: string, listener: () => void) => system.listeners.add(listener),
    removeEventListener: (_: string, listener: () => void) => system.listeners.delete(listener),
  }));
  localStorage.clear();
  root.className = '';
  document.head.innerHTML = '<meta name="theme-color" content="#f7f7f2"><meta name="color-scheme" content="light">';
  stop = watchTheme();
});

afterEach(() => {
  stop();
  setThemePreference('system');
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('preferência de tema', () => {
  it('sem escolha segue o sistema, inclusive quando ele muda, e não grava nada', () => {
    expect(themePreference()).toBe('system');
    expect(root).not.toHaveClass('dark');
    systemTurns(true);
    expect(root).toHaveClass('dark');
    expect([meta('theme-color'), meta('color-scheme')]).toEqual([THEME_COLORS.dark, 'dark']);
    systemTurns(false);
    expect(root).not.toHaveClass('dark');
    expect(localStorage).toHaveLength(0);
  });

  it('a escolha vale sobre o sistema, e voltar para Sistema apaga o que foi gravado', () => {
    setThemePreference('dark');
    expect(localStorage.getItem(THEME_KEY)).toBe('dark');
    expect(root).toHaveClass('dark');
    setThemePreference('light');
    systemTurns(true);
    expect(root).not.toHaveClass('dark');
    setThemePreference('system');
    expect(localStorage.getItem(THEME_KEY)).toBeNull();
    expect(root).toHaveClass('dark');
  });

  it('acompanha a escolha feita em outra aba', () => {
    localStorage.setItem(THEME_KEY, 'dark');
    window.dispatchEvent(new StorageEvent('storage', { key: 'outra-coisa' }));
    expect(root).not.toHaveClass('dark');
    window.dispatchEvent(new StorageEvent('storage', { key: THEME_KEY }));
    expect(root).toHaveClass('dark');
  });

  it('sem poder gravar, a escolha vale até fechar a página', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('bloqueado'); });
    setThemePreference('dark');
    expect(root).toHaveClass('dark');
    expect(currentTheme()).toBe('dark');
  });

  it('o painel mostra a escolha atual e troca o tema', async () => {
    render(<AppearancePanel />);
    expect(screen.getByRole('radio', { name: /Sistema/ })).toBeChecked();
    await userEvent.click(screen.getByRole('radio', { name: /Escuro/ }));
    expect(screen.getByRole('radio', { name: /Escuro/ })).toBeChecked();
    expect(root).toHaveClass('dark');
  });
});

describe('script antes da primeira pintura', () => {
  it('vem antes de qualquer estilo ou módulo', () => {
    const script = html.indexOf('<script>');
    expect(script).toBeGreaterThan(html.indexOf('name="color-scheme"'));
    expect(script).toBeLessThan(html.indexOf('<script type="module"'));
    expect(html.slice(0, script)).not.toMatch(/rel="stylesheet"/);
  });

  it.each([null, 'light', 'dark', 'lixo'].flatMap((saved) => [false, true].map((dark) => [saved, dark] as const)))('gravado %s com sistema escuro=%s dá o mesmo resultado que o app', (saved, dark) => {
    system.matches = dark;
    if (saved) localStorage.setItem(THEME_KEY, saved);
    new Function(beforePaint)();
    expect(root.classList.contains('dark')).toBe(currentTheme() === 'dark');
    expect(meta('theme-color')).toBe(THEME_COLORS[currentTheme()]);
    expect(meta('color-scheme')).toBe(currentTheme());
  });

  it('com o armazenamento bloqueado segue o sistema', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('bloqueado'); });
    system.matches = true;
    new Function(beforePaint)();
    expect(root).toHaveClass('dark');
  });
});
