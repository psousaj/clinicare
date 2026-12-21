// Lê, do DOCX gerado pelo editor, as mesmas partes em que a API procura variáveis
// (`inspectDocxPlaceholders`): `word/document.xml`, cabeçalhos e rodapés. Usa o `DecompressionStream` do
// navegador, sem biblioteca de ZIP no bundle.
const PARTS = /^word\/(document|header|footer)\d*\.xml$/;
const EOCD = 0x06054b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;
const ENCRYPTED = 0x1;

/** Teto da soma das partes lidas, já descomprimidas: um DOCX maior que isso não é lido aqui. */
export const MAX_TEMPLATE_XML_BYTES = 32 * 1024 * 1024;

export type ReadDocxOptions = { maxUncompressedBytes?: number };

/**
 * XML das partes com variáveis, unidas por quebra de linha. `null` quando os bytes não são um DOCX que
 * dê para ler aqui (ZIP inválido, truncado ou ZIP64, entrada cifrada, compressão diferente de deflate,
 * deflate corrompido, partes acima de `maxUncompressedBytes` ou sem `word/document.xml`): quem confere
 * variáveis não deve enviar um documento que não conseguiu ler.
 */
export async function readDocxTemplateXml(bytes: ArrayBuffer, options: ReadDocxOptions = {}): Promise<string | null> {
  let budget = options.maxUncompressedBytes ?? MAX_TEMPLATE_XML_BYTES;
  try {
    const view = new DataView(bytes);
    const end = findEndOfCentralDirectory(view);
    if (end < 0) return null;
    const count = view.getUint16(end + 10, true);
    let offset = view.getUint32(end + 16, true);
    const parts: { name: string; xml: string }[] = [];
    for (let index = 0; index < count; index += 1) {
      if (view.getUint32(offset, true) !== CENTRAL) return null;
      const flags = view.getUint16(offset + 8, true);
      const method = view.getUint16(offset + 10, true);
      // Com data descriptor (bit 3), só o diretório central traz os tamanhos certos: eles valem aqui.
      const compressedSize = view.getUint32(offset + 20, true);
      const nameLength = view.getUint16(offset + 28, true);
      const extraLength = view.getUint16(offset + 30, true);
      const commentLength = view.getUint16(offset + 32, true);
      const localOffset = view.getUint32(offset + 42, true);
      const name = new TextDecoder().decode(new Uint8Array(bytes, offset + 46, nameLength));
      offset += 46 + nameLength + extraLength + commentLength;
      if (!PARTS.test(name)) continue;
      if (view.getUint32(localOffset, true) !== LOCAL) return null;
      if ((flags | view.getUint16(localOffset + 6, true)) & ENCRYPTED) return null;
      const dataStart = localOffset + 30 + view.getUint16(localOffset + 26, true) + view.getUint16(localOffset + 28, true);
      const content = await inflate(new Uint8Array(bytes, dataStart, compressedSize), method, budget);
      if (!content) return null;
      budget -= content.length;
      parts.push({ name, xml: new TextDecoder().decode(content) });
    }
    if (!parts.some((part) => part.name === 'word/document.xml')) return null;
    return parts.map((part) => part.xml).join('\n');
  } catch {
    return null;
  }
}

function findEndOfCentralDirectory(view: DataView): number {
  // O registro final tem 22 bytes e pode vir seguido de um comentário de até 65535 bytes.
  for (let offset = view.byteLength - 22; offset >= Math.max(0, view.byteLength - 22 - 0xffff); offset -= 1) {
    if (view.getUint32(offset, true) === EOCD) return offset;
  }
  return -1;
}

/** Conteúdo da entrada, ou `null` se a compressão não for suportada ou o resultado passar de `budget` bytes. */
async function inflate(data: Uint8Array, method: number, budget: number): Promise<Uint8Array | null> {
  if (method === 0) return data.length <= budget ? data : null;
  if (method !== 8 || typeof DecompressionStream === 'undefined') return null;
  const body = new Response(data as Uint8Array<ArrayBuffer>).body;
  if (!body) return null;
  // Conta o que já saiu do stream: o tamanho declarado no ZIP não basta para barrar uma bomba de deflate.
  const reader = body.pipeThrough(new DecompressionStream('deflate-raw')).getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > budget) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  const result = new Uint8Array(size);
  let position = 0;
  for (const chunk of chunks) {
    result.set(chunk, position);
    position += chunk.length;
  }
  return result;
}
