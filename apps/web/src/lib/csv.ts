// CSV para planilha em português: `;` entre as células, vírgula decimal e BOM, para o Excel ler os acentos.

/** Texto, número inteiro, dinheiro em centavos ou célula vazia. */
export type CsvCell = string | number | { cents: number } | null;

// Um nome que começa por um destes sinais viraria fórmula ao abrir a planilha. O apóstrofo faz dele só texto.
const FORMULA = /^(?:\s*[=+\-@]|[\t\r])/;

function cellText(cell: CsvCell) {
  if (cell === null) return '';
  if (typeof cell === 'number') return String(cell).replace('.', ',');
  if (typeof cell === 'object') return `${cell.cents < 0 ? '-' : ''}${Math.floor(Math.abs(cell.cents) / 100)},${String(Math.abs(cell.cents) % 100).padStart(2, '0')}`;
  const text = FORMULA.test(cell) ? `'${cell}` : cell;
  return /[;"\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

export const toCsv = (rows: ReadonlyArray<readonly CsvCell[]>) => `\uFEFF${rows.map((row) => `${row.map(cellText).join(';')}\r\n`).join('')}`;

export function downloadCsv(name: string, csv: string) {
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  // Libera o endereço depois que o navegador já iniciou o download.
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
}
