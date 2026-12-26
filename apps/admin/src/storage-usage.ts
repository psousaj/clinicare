const units = ['B', 'KB', 'MB', 'GB'];
const number = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 1 });

/** Tamanho em pt-BR, com até uma casa decimal. Base 1000, como nos limites de arquivo do produto (10 MB = 10.000.000 bytes). */
export function formatBytes(bytes: number): string {
  let value = bytes;
  let unit = 0;
  // 999,95 já seria escrito "1.000": passa para a unidade seguinte.
  while (value >= (unit === 0 ? 1000 : 999.95) && unit < units.length - 1) {
    value /= 1000;
    unit += 1;
  }
  return `${number.format(value)}\u00a0${units[unit]}`;
}

export function formatFileCount(files: number): string {
  if (files === 0) return 'Nenhum arquivo';
  return `${number.format(files)}\u00a0${files === 1 ? 'arquivo' : 'arquivos'}`;
}
