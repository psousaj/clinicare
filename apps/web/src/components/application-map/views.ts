import type { ApplicationPoint, ApplicationView } from './types';

type Landmark = { id: string; label: string; x: number; y: number };
type ViewInfo = { label: string; short: string; box: { width: number; height: number }; landmarks: Landmark[] };

export const viewOrder: ApplicationView[] = ['face_front', 'face_right', 'face_left', 'body_front', 'body_back'];
/** Escala de `x` e `y` nos pontos gravados. */
export const SCALE = 10_000;

const face = { width: 400, height: 500 }, body = { width: 400, height: 900 };
const place = (box: ViewInfo['box'], label: string, x: number, y: number): Landmark => ({ id: `${label}-${x}`, label, x: Math.round((x / box.width) * SCALE), y: Math.round((y / box.height) * SCALE) });
/** `offset` é a distância do meio. De frente, o lado direito do paciente fica à esquerda da imagem; de costas, à direita. */
const pair = (box: ViewInfo['box'], label: string, offset: number, y: number, back = false) => [
  place(box, `${label}, lado direito`, back ? 200 + offset : 200 - offset, y),
  place(box, `${label}, lado esquerdo`, back ? 200 - offset : 200 + offset, y),
];

const profile: [string, number, number][] = [
  ['Testa', 290, 160], ['Glabela', 324, 188], ['Têmpora', 246, 214], ['Canto externo do olho', 256, 243], ['Maçã do rosto', 268, 290], ['Dorso do nariz', 334, 266],
  ['Ponta do nariz', 350, 300], ['Lábio superior', 326, 341], ['Lábio inferior', 326, 359], ['Queixo', 318, 402], ['Ângulo da mandíbula', 206, 350], ['Abaixo do queixo', 272, 420], ['Pescoço', 190, 440],
];

// Lugares de partida para criar um ponto sem apontar no desenho. São coordenadas destes desenhos, não um atlas anatômico.
export const views: Record<ApplicationView, ViewInfo> = {
  face_front: {
    label: 'Rosto de frente', short: 'Rosto', box: face,
    landmarks: [
      place(face, 'Testa, centro', 200, 155), ...pair(face, 'Testa', 55, 160), place(face, 'Glabela', 200, 205), ...pair(face, 'Cauda da sobrancelha', 106, 206), ...pair(face, 'Canto externo do olho', 92, 240),
      ...pair(face, 'Maçã do rosto', 82, 290), place(face, 'Dorso do nariz', 200, 265), place(face, 'Ponta do nariz', 200, 308), ...pair(face, 'Ao lado do nariz', 40, 322), place(face, 'Lábio superior', 200, 344), place(face, 'Lábio inferior', 200, 361),
      ...pair(face, 'Canto da boca', 55, 350), place(face, 'Queixo', 200, 403), ...pair(face, 'Ângulo da mandíbula', 98, 350), place(face, 'Pescoço', 200, 455),
    ],
  },
  face_right: { label: 'Perfil direito', short: 'Perfil direito', box: face, landmarks: profile.map(([label, x, y]) => place(face, label, x, y)) },
  face_left: { label: 'Perfil esquerdo', short: 'Perfil esquerdo', box: face, landmarks: profile.map(([label, x, y]) => place(face, label, 400 - x, y)) },
  body_front: {
    label: 'Corpo de frente', short: 'Corpo', box: body,
    landmarks: [
      ...pair(body, 'Ombro', 98, 205), ...pair(body, 'Axila', 82, 238), ...pair(body, 'Braço', 114, 270), ...pair(body, 'Antebraço', 138, 385), ...pair(body, 'Mão', 158, 468), ...pair(body, 'Peito', 40, 235),
      place(body, 'Abdome, acima do umbigo', 200, 312), place(body, 'Abdome, abaixo do umbigo', 200, 380), ...pair(body, 'Flanco', 52, 335), ...pair(body, 'Coxa', 42, 540), ...pair(body, 'Joelho', 37, 640), ...pair(body, 'Perna', 37, 730), ...pair(body, 'Pé', 44, 866),
    ],
  },
  body_back: {
    label: 'Corpo de costas', short: 'Costas', box: body,
    landmarks: [
      place(body, 'Nuca', 200, 145), ...pair(body, 'Ombro', 98, 205, true), ...pair(body, 'Escápula', 38, 235, true), ...pair(body, 'Braço', 114, 270, true), ...pair(body, 'Antebraço', 138, 385, true),
      place(body, 'Lombar', 200, 365), ...pair(body, 'Flanco', 52, 340, true), ...pair(body, 'Glúteo', 42, 430, true), ...pair(body, 'Coxa', 42, 540, true), ...pair(body, 'Atrás do joelho', 38, 640, true), ...pair(body, 'Panturrilha', 38, 715, true), ...pair(body, 'Calcanhar', 37, 866, true),
    ],
  },
};

/** O que cada borda do desenho mostra, sempre do ponto de vista do paciente. No perfil só há um lado. */
export const edges: Record<ApplicationView, { left?: Side; right?: Side; whole?: Side }> = {
  face_front: { left: 'direito', right: 'esquerdo' },
  face_right: { whole: 'direito' },
  face_left: { whole: 'esquerdo' },
  body_front: { left: 'direito', right: 'esquerdo' },
  body_back: { left: 'esquerdo', right: 'direito' },
};
export type Side = 'direito' | 'esquerdo';

const MIDDLE = 100;
/** `lado direito do paciente`, `lado esquerdo do paciente` ou `centro`. */
export function sideOf({ view, x }: Pick<ApplicationPoint, 'view' | 'x'>) {
  const { left, right, whole } = edges[view];
  if (!whole && Math.abs(x - SCALE / 2) <= MIDDLE) return 'centro';
  return `lado ${whole ?? (x < SCALE / 2 ? left : right)} do paciente`;
}
/** `Rosto de frente, lado direito`: na lista, onde o desenho ao lado já diz que o lado é o do paciente. */
export const shortPlaceOf = (point: Pick<ApplicationPoint, 'view' | 'x'>) => placeOf(point).replace(' do paciente', '');
/** `Rosto de frente, lado direito do paciente`. No perfil, o nome do desenho já diz o lado. */
export const placeOf = (point: Pick<ApplicationPoint, 'view' | 'x'>) => (edges[point.view].whole ? views[point.view].label : `${views[point.view].label}, ${sideOf(point)}`);
/** Posição em palavras, para quem não vê o desenho. */
export const positionOf = ({ x, y }: Pick<ApplicationPoint, 'x' | 'y'>) => `${Math.round(x / 100)}% da largura, ${Math.round(y / 100)}% da altura`;
