import type { ApplicationUnit, ApplicationView } from '@clinicare/config/application-map';

export type { ApplicationTotal, ApplicationUnit, ApplicationView } from '@clinicare/config/application-map';

export type ApplicationPoint = {
  id: string;
  view: ApplicationView;
  /** Inteiros de 0 a 10000, relativos à largura e à altura da caixa do desenho (`views[view].box`), nunca em pixels. */
  x: number;
  y: number;
  product: string;
  /** Decimal em texto, com ponto, até 3 casas e maior que zero. Nunca passa por ponto flutuante. */
  quantity: string;
  unit: ApplicationUnit;
  lot?: string;
  note?: string;
};

export type ApplicationProduct = { id: string; name: string; unit: ApplicationUnit };

/** `date` aceita data civil (AAAA-MM-DD) ou instante ISO. */
export type PreviousApplications = { date: string; points: ApplicationPoint[] };
