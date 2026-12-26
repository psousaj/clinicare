// Tema da interface (ADR 0031): a escolha fica neste aparelho; sem escolha, segue o sistema.
import { useSyncExternalStore } from 'react';

export const THEME_KEY = 'clinicare:tema';
export const themePreferences = ['system', 'light', 'dark'] as const;
export type ThemePreference = (typeof themePreferences)[number];
export type Theme = 'light' | 'dark';

/** Cor da barra do navegador. O index.html aplica as mesmas antes da primeira pintura. */
export const THEME_COLORS: Record<Theme, string> = { light: '#f7f7f2', dark: '#0f1714' };

const systemDark = () => matchMedia('(prefers-color-scheme: dark)');
const listeners = new Set<() => void>();
/** Vale quando o navegador não deixa gravar: a escolha dura até fechar a página. */
let unsaved: ThemePreference | null = null;

export function themePreference(): ThemePreference {
  if (unsaved) return unsaved;
  try {
    const saved = localStorage.getItem(THEME_KEY);
    return saved === 'light' || saved === 'dark' ? saved : 'system';
  } catch {
    return 'system';
  }
}

export function currentTheme(): Theme {
  const preference = themePreference();
  if (preference !== 'system') return preference;
  return systemDark().matches ? 'dark' : 'light';
}

function applyTheme() {
  const root = document.documentElement, theme = currentTheme();
  if (root.classList.contains('dark') !== (theme === 'dark')) {
    // Troca de uma vez: sem isto, cada botão e linha faria a própria transição de cor.
    root.classList.add('theme-switching');
    root.classList.toggle('dark', theme === 'dark');
    getComputedStyle(root).getPropertyValue('color');
    requestAnimationFrame(() => root.classList.remove('theme-switching'));
  }
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', THEME_COLORS[theme]);
  document.querySelector('meta[name="color-scheme"]')?.setAttribute('content', theme);
  listeners.forEach((listener) => listener());
}

export function setThemePreference(preference: ThemePreference) {
  unsaved = null;
  try {
    if (preference === 'system') localStorage.removeItem(THEME_KEY);
    else localStorage.setItem(THEME_KEY, preference);
  } catch {
    unsaved = preference;
  }
  applyTheme();
}

/** Acompanha a mudança do sistema e a escolha feita em outra aba. Chamado uma vez, ao abrir o app. */
export function watchTheme() {
  const system = systemDark();
  const onStorage = ({ key }: StorageEvent) => { if (key === THEME_KEY || key === null) applyTheme(); };
  system.addEventListener('change', applyTheme);
  window.addEventListener('storage', onStorage);
  applyTheme();
  return () => { system.removeEventListener('change', applyTheme); window.removeEventListener('storage', onStorage); };
}

const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export const useThemePreference = () => useSyncExternalStore(subscribe, themePreference);
export const useTheme = () => useSyncExternalStore(subscribe, currentTheme);
