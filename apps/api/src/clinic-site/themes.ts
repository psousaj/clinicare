/**
 * Cores do site da clínica: lista fechada, para que nenhuma escolha deixe texto ilegível. O `id` fica no banco e não
 * muda. Todo valor é `#rrggbb`, porque vai direto para o CSS.
 */
export type SiteTheme = {
  name: string;
  /** Parede: o fundo da abertura e do rodapé, e o que se escreve nela. */
  wall: string;
  onWall: string;
  /** Botão sobre a parede (só em telas largas). */
  wallButton: string;
  onWallButton: string;
  /** Página, fundo do contato e textos sobre os dois. */
  paper: string;
  tint: string;
  ink: string;
  muted: string;
  /** Botão e links sobre `paper` e `tint`. */
  accent: string;
  onAccent: string;
  /** Contorno dos campos: 3:1 contra o campo branco e contra `tint`. */
  field: string;
  /** Divisória entre itens, só decorativa. */
  line: string;
};

export const SITE_THEMES = {
  rosa: {
    name: 'Rosa',
    wall: '#f2bfc4', onWall: '#43101f', wallButton: '#43101f', onWallButton: '#ffffff',
    paper: '#ffffff', tint: '#fbeaec', ink: '#331019', muted: '#70464f',
    accent: '#8f1f43', onAccent: '#ffffff', field: '#96717a', line: '#ecd3d7',
  },
  vinho: {
    name: 'Vinho',
    wall: '#6b1530', onWall: '#ffeef0', wallButton: '#ffd9dd', onWallButton: '#4c0c20',
    paper: '#ffffff', tint: '#f7ebed', ink: '#2c0d17', muted: '#6c4a53',
    accent: '#6b1530', onAccent: '#ffffff', field: '#92737b', line: '#e6d2d6',
  },
  areia: {
    name: 'Areia',
    wall: '#dcc0a4', onWall: '#3a2110', wallButton: '#3a2110', onWallButton: '#ffffff',
    paper: '#ffffff', tint: '#f5ede4', ink: '#2c1b0f', muted: '#66503f',
    accent: '#6f4122', onAccent: '#ffffff', field: '#8b7565', line: '#e4d7ca',
  },
  oliva: {
    name: 'Oliva',
    wall: '#4a4d1c', onWall: '#f8f7dc', wallButton: '#e9e79b', onWallButton: '#2d2f0e',
    paper: '#ffffff', tint: '#f1f1e0', ink: '#22230f', muted: '#575942',
    accent: '#4a4d1c', onAccent: '#ffffff', field: '#7c7e63', line: '#dcdcc4',
  },
  ceu: {
    name: 'Azul-céu',
    wall: '#b5cef0', onWall: '#10264f', wallButton: '#10264f', onWallButton: '#ffffff',
    paper: '#ffffff', tint: '#e9f0fa', ink: '#0f1f3d', muted: '#475874',
    accent: '#1c478f', onAccent: '#ffffff', field: '#6b7d99', line: '#d0dced',
  },
  grafite: {
    name: 'Grafite',
    wall: '#2e2c30', onWall: '#f7f5f7', wallButton: '#ffffff', onWallButton: '#2e2c30',
    paper: '#ffffff', tint: '#f1f0f2', ink: '#232125', muted: '#5b585e',
    accent: '#2e2c30', onAccent: '#ffffff', field: '#7e7b82', line: '#dddbdf',
  },
} as const satisfies Record<string, SiteTheme>;

export type SiteThemeId = keyof typeof SITE_THEMES;

export const SITE_THEME_IDS = Object.keys(SITE_THEMES) as SiteThemeId[];
export const DEFAULT_SITE_THEME: SiteThemeId = 'rosa';
export const isSiteThemeId = (value: unknown): value is SiteThemeId => typeof value === 'string' && Object.hasOwn(SITE_THEMES, value);

/** Mensagem de erro do formulário, igual em todas as cores. */
export const SITE_ERROR_COLOR = '#a3131a';
