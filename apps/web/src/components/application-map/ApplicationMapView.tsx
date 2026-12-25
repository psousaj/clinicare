import './application-map.css';
import { ApplicationDrawing } from './drawings';
import { pointCount, productTones, spreadLabels } from './points';
import { amount } from './quantity';
import { applicationTotals } from './totals';
import type { ApplicationPoint, ApplicationView } from './types';
import { SCALE, edges, placeOf, viewOrder, views } from './views';

/** Totais por produto e unidade. */
export function ApplicationTotals({ points, empty }: { points: ApplicationPoint[]; empty?: string }) {
  const tone = productTones(points), totals = applicationTotals(points);
  if (!totals.length) return empty ? <p className="amap-hint">{empty}</p> : null;
  return (
    <ul className="amap-totals" aria-label="Totais por produto">
      {totals.map(({ product, unit, quantity, points: count }) => (
        <li key={`${unit}-${product}`} data-tone={tone(product)}>
          <span className="amap-total-product">{product}</span> <strong>{amount(quantity, unit)}</strong> <small>{pointCount(count)}</small>
        </li>
      ))}
    </ul>
  );
}

/** Lista numerada, na mesma numeração do desenho. */
export function ApplicationPointList({ points }: { points: ApplicationPoint[] }) {
  const tone = productTones(points);
  return (
    <ol className="amap-list amap-list--static">
      {points.map((point, index) => (
        <li key={point.id} data-tone={tone(point.product)}>
          <span className="amap-number" aria-hidden="true">{index + 1}</span>
          <div className="amap-item">
            <span className="amap-item-main"><strong>{point.product}</strong> <span className="amap-amount">{amount(point.quantity, point.unit)}</span></span>
            <small>{placeOf(point)}{point.lot && `. Lote ${point.lot}`}</small>
            {point.note && <small className="amap-note">{point.note}</small>}
          </div>
        </li>
      ))}
    </ol>
  );
}

function PrintedDrawing({ view, points }: { view: ApplicationView; points: ApplicationPoint[] }) {
  const { box, label } = views[view], { left, right, whole } = edges[view];
  const tone = productTones(points);
  const here = points.flatMap((point, index) => (point.view === view ? [{ point, number: index + 1, x: (point.x / SCALE) * box.width, y: (point.y / SCALE) * box.height }] : []));
  // O corpo sai bem mais reduzido que o rosto: o número cresce na caixa para ficar do mesmo tamanho no papel.
  const radius = box.height > 500 ? 25 : 19;
  const labels = spreadLabels(here, radius, box);
  return (
    <figure className="amap-figure" data-body={box.height > 500 || undefined}>
      <div role="img" aria-label={`${label}, com ${pointCount(here.length)}: ${here.map(({ number }) => number).join(', ')}`}>
        <ApplicationDrawing view={view}>
          {!whole && [left, right].map((side, index) => <text key={side} className="amap-side-letter" x={index ? box.width - 6 : 6} y={radius * 1.5} fontSize={radius * 1.5} textAnchor={index ? 'end' : 'start'}>{side === 'direito' ? 'D' : 'E'}</text>)}
          {here.map(({ x, y, number, point }, index) => {
            const at = labels[index]!, moved = Math.hypot(at.x - x, at.y - y) > 3;
            return (
              <g key={point.id} className="amap-mark" data-tone={tone(point.product)}>
                {moved && <><line x1={x} y1={y} x2={at.x} y2={at.y} /><circle className="amap-mark-spot" cx={x} cy={y} r={radius / 4} /></>}
                <circle className="amap-mark-dot" cx={at.x} cy={at.y} r={radius} />
                <text x={at.x} y={at.y + radius * 0.38} fontSize={radius * 1.1} textAnchor="middle">{number}</text>
              </g>
            );
          })}
        </ApplicationDrawing>
      </div>
      <figcaption>
        <strong>{label}</strong>
        <span>{whole ? `Lado ${whole} do paciente` : 'D e E: lados direito e esquerdo do paciente'}</span>
      </figcaption>
    </figure>
  );
}

/** Mapa pronto, só para leitura: desenhos usados, pontos, lista e totais. Serve ao histórico e à impressão em preto e branco. */
export function ApplicationMapView({ points }: { points: ApplicationPoint[] }) {
  if (!points.length) return <p className="amap-hint">Nenhuma aplicação registrada.</p>;
  return (
    <div className="amap amap-view">
      <div className="amap-figures">
        {viewOrder.filter((view) => points.some((point) => point.view === view)).map((view) => <PrintedDrawing key={view} view={view} points={points} />)}
      </div>
      <div className="amap-record">
        <ApplicationTotals points={points} />
        <ApplicationPointList points={points} />
      </div>
    </div>
  );
}
