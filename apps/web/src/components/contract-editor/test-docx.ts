// Só para testes: monta um ZIP mínimo com as partes dadas, guardadas sem compressão ou com deflate.
export type TestDocxOptions = {
  deflate?: boolean;
  comment?: string;
  /** Tamanhos e CRC só depois dos dados (bit 3), zerados no cabeçalho local, como fazem os geradores em stream. */
  dataDescriptor?: boolean;
  /** Marca as entradas como cifradas (bit 0), sem cifrar de fato. */
  encrypted?: boolean;
  /** Troca os dados comprimidos de `word/document.xml` por bytes que não são deflate válido. */
  corruptDocument?: boolean;
};

const word = (body: string) => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`;
/** Parágrafo com um run por trecho: `paragraph('{patient.', 'cpf}')` parte a variável em dois runs. */
export const paragraph = (...runs: string[]) => `<w:p>${runs.map((run) => `<w:r><w:t xml:space="preserve">${run}</w:t></w:r>`).join('')}</w:p>`;

export async function testDocx(parts: Record<string, string>, options: TestDocxOptions = {}): Promise<ArrayBuffer> {
  const encoder = new TextEncoder();
  const chunks: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  const entries = Object.entries({ '[Content_Types].xml': '<Types/>', ...parts });
  for (const [name, text] of entries) {
    const raw = encoder.encode(name.endsWith('document.xml') && !text.startsWith('<?xml') ? word(text) : text);
    const compressed = options.deflate ? await deflate(raw) : raw;
    const data = options.corruptDocument && name === 'word/document.xml' ? new Uint8Array(compressed.length).fill(0xff) : compressed;
    const method = options.deflate ? 8 : 0;
    const flags = (options.encrypted ? 0x1 : 0) | (options.dataDescriptor ? 0x8 : 0);
    const nameBytes = encoder.encode(name);
    const crc = crc32(raw);
    const local = header(30, nameBytes, (view) => {
      view.setUint32(0, 0x04034b50, true);
      view.setUint16(4, 20, true);
      view.setUint16(6, flags, true);
      view.setUint16(8, method, true);
      if (!options.dataDescriptor) {
        view.setUint32(14, crc, true);
        view.setUint32(18, data.length, true);
        view.setUint32(22, raw.length, true);
      }
      view.setUint16(26, nameBytes.length, true);
    });
    const descriptor = options.dataDescriptor ? header(16, new Uint8Array(), (view) => {
      view.setUint32(0, 0x08074b50, true);
      view.setUint32(4, crc, true);
      view.setUint32(8, data.length, true);
      view.setUint32(12, raw.length, true);
    }) : new Uint8Array();
    central.push(header(46, nameBytes, (view) => {
      view.setUint32(0, 0x02014b50, true);
      view.setUint16(4, 20, true);
      view.setUint16(6, 20, true);
      view.setUint16(8, flags, true);
      view.setUint16(10, method, true);
      view.setUint32(16, crc, true);
      view.setUint32(20, data.length, true);
      view.setUint32(24, raw.length, true);
      view.setUint16(28, nameBytes.length, true);
      view.setUint32(42, offset, true);
    }));
    chunks.push(local, data, descriptor);
    offset += local.length + data.length + descriptor.length;
  }
  const centralSize = central.reduce((size, chunk) => size + chunk.length, 0);
  const comment = encoder.encode(options.comment ?? '');
  const end = header(22, comment, (view) => {
    view.setUint32(0, 0x06054b50, true);
    view.setUint16(8, entries.length, true);
    view.setUint16(10, entries.length, true);
    view.setUint32(12, centralSize, true);
    view.setUint32(16, offset, true);
    view.setUint16(20, comment.length, true);
  });
  const all = [...chunks, ...central, end];
  const result = new Uint8Array(all.reduce((size, chunk) => size + chunk.length, 0));
  let position = 0;
  for (const chunk of all) {
    result.set(chunk, position);
    position += chunk.length;
  }
  return result.buffer;
}

function header(size: number, tail: Uint8Array, write: (view: DataView) => void): Uint8Array {
  const bytes = new Uint8Array(size + tail.length);
  write(new DataView(bytes.buffer));
  bytes.set(tail, size);
  return bytes;
}

async function deflate(data: Uint8Array): Promise<Uint8Array> {
  const body = new Response(data as Uint8Array<ArrayBuffer>).body!;
  return new Uint8Array(await new Response(body.pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer());
}

function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (crc ^ 0xffffffff) >>> 0;
}
