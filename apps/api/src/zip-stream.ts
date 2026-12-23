/**
 * Escritor de ZIP em fluxo, sem compressão (STORE): o que entra aqui já é comprimido (fotos e PDFs). Só um arquivo
 * fica em memória por vez, porque a próxima entrada só é pedida quando quem lê pede mais bytes. Não faz ZIP64: o que
 * o exigiria é recusado.
 */
import { crc32 } from 'node:zlib';

export type ZipEntry = { name: string; data: Uint8Array; modifiedAt?: Date };
/** Máximos do ZIP clássico: os valores com todos os bits ligados são a marca de ZIP64. */
export type ZipLimits = { entries: number; bytes: number };
const ZIP32: ZipLimits = { entries: 0xfffe, bytes: 0xfffffffe };

const UTF8_NAMES = 0x0800;
const VERSION = 20;
const encoder = new TextEncoder();

const tooLarge = (what: string) => Object.assign(new Error(`O ZIP ${what} e exigiria ZIP64, que não é suportado.`), { code: 'ZIP64_REQUIRED' });

/** Caminho relativo com `/`: nada que possa escrever fora da pasta em que o ZIP for aberto. */
function checkName(name: string, taken: Set<string>) {
  const unsafe = /^[A-Za-z]:/.test(name) || name.includes('\\') || /[\u0000-\u001f\u007f]/.test(name)
    // Segmento vazio cobre nome vazio, absoluto, `//` e nome de pasta.
    || name.split('/').some((segment) => segment === '' || segment === '.' || segment === '..');
  if (unsafe) throw new Error(`Nome de arquivo inválido no ZIP: ${JSON.stringify(name)}.`);
  if (taken.has(name)) throw new Error(`Nome de arquivo repetido no ZIP: ${JSON.stringify(name)}.`);
  taken.add(name);
}

const dosTime = (date: Date) => (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1);
const dosDate = (date: Date) => {
  const year = Math.min(Math.max(date.getFullYear(), 1980), 2107);
  return ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
};

/** Registro de tamanho fixo seguido do nome; os campos são [tamanho em bytes, valor], em little-endian. */
function record(fields: Array<[2 | 4, number]>, name?: Uint8Array): Uint8Array {
  const fixed = fields.reduce((total, [size]) => total + size, 0);
  const bytes = new Uint8Array(fixed + (name?.length ?? 0));
  const view = new DataView(bytes.buffer);
  let offset = 0;
  for (const [size, value] of fields) {
    if (size === 2) view.setUint16(offset, value, true);
    else view.setUint32(offset, value >>> 0, true);
    offset += size;
  }
  if (name) bytes.set(name, fixed);
  return bytes;
}

export function createZipStream(
  entries: AsyncIterable<ZipEntry> | Iterable<ZipEntry>,
  { limits = ZIP32, onError }: { limits?: ZipLimits; onError?: (error: unknown) => void } = {},
): ReadableStream<Uint8Array> {
  const iterator: AsyncIterator<ZipEntry> | Iterator<ZipEntry> = Symbol.asyncIterator in entries
    ? entries[Symbol.asyncIterator]()
    : entries[Symbol.iterator]();
  const names = new Set<string>();
  const directory: Uint8Array[] = [];
  let offset = 0;
  let directorySize = 0;
  let cancelled = false;
  // Encerra o gerador: o que ainda não foi lido deixa de ser lido.
  const stop = async () => { try { await iterator.return?.(); } catch { /* quem lê já desistiu */ } };

  function add(entry: ZipEntry): Uint8Array {
    checkName(entry.name, names);
    const name = encoder.encode(entry.name);
    if (name.length > 0xffff) throw tooLarge('teria um nome longo demais');
    if (names.size > limits.entries) throw tooLarge('teria arquivos demais');
    const size = entry.data.byteLength;
    if (offset + 30 + name.length + size > limits.bytes) throw tooLarge('passaria de 4 GB');
    const modified = entry.modifiedAt ?? new Date();
    const crc = crc32(entry.data);
    const common: Array<[2 | 4, number]> = [[2, VERSION], [2, UTF8_NAMES], [2, 0], [2, dosTime(modified)], [2, dosDate(modified)], [4, crc], [4, size], [4, size], [2, name.length], [2, 0]];
    const header = record([[4, 0x04034b50], ...common], name);
    const central = record([[4, 0x02014b50], [2, VERSION], ...common, [2, 0], [2, 0], [2, 0], [4, 0], [4, offset]], name);
    directory.push(central);
    directorySize += central.length;
    offset += header.length + size;
    if (directorySize > limits.bytes) throw tooLarge('teria um índice grande demais');
    return header;
  }

  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const next = await iterator.next();
        if (cancelled) return;
        if (!next.done) {
          controller.enqueue(add(next.value));
          if (next.value.data.byteLength) controller.enqueue(next.value.data);
          return;
        }
        for (const central of directory) controller.enqueue(central);
        controller.enqueue(record([[4, 0x06054b50], [2, 0], [2, 0], [2, directory.length], [2, directory.length], [4, directorySize], [4, offset], [2, 0]]));
        controller.close();
      } catch (error) {
        await stop();
        if (cancelled) return;
        onError?.(error);
        controller.error(error);
      }
    },
    cancel() {
      cancelled = true;
      // Sem `await`: com uma leitura em andamento, o gerador só encerra quando ela termina.
      void stop();
    },
    // Sem adiantamento: nada é lido antes de alguém pedir.
  }, { highWaterMark: 0 });
}
