import { describe, expect, it } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import PizZip from 'pizzip';
import { createZipStream, type ZipEntry } from './zip-stream';

const bytes = (text: string) => new TextEncoder().encode(text);
const collect = async (stream: ReadableStream<Uint8Array>) => new Uint8Array(await new Response(stream).arrayBuffer());
/** Lê e descarta, para quando só o fim interessa: no Bun 1.3.10, juntar dezenas de milhares de pedaços passa de 30 s. */
const drain = async (stream: ReadableStream<Uint8Array>) => {
  const reader = stream.getReader();
  while (!(await reader.read()).done);
};

const sample: ZipEntry[] = [
  { name: 'dados.json', data: bytes('{"observações":"ção"}') },
  { name: 'fotos/ação-é-1.bin', data: Uint8Array.from({ length: 70_000 }, (_, index) => (index * 31) % 256) },
  { name: 'vazio.txt', data: new Uint8Array(0), modifiedAt: new Date(1970, 0, 1) },
];

/** Gerador que anota quantas entradas foram produzidas e se foi encerrado. */
function tracked(count: number) {
  const state = { produced: 0, closed: false };
  async function* entries(): AsyncGenerator<ZipEntry> {
    try {
      for (let index = 0; index < count; index += 1) {
        state.produced += 1;
        yield { name: `arquivo-${index}.txt`, data: bytes(`conteúdo ${index}`) };
      }
    } finally {
      state.closed = true;
    }
  }
  return { state, entries: entries() };
}

describe('zip em fluxo', () => {
  it('é relido com nomes em UTF-8, conteúdo e CRC íntegros', async () => {
    const zip = await collect(createZipStream(sample));
    const archive = new PizZip(zip, { checkCRC32: true });
    expect(Object.keys(archive.files)).toEqual(sample.map((entry) => entry.name));
    for (const entry of sample) expect(Buffer.from(archive.files[entry.name]!.asUint8Array()).equals(Buffer.from(entry.data))).toBe(true);
    const view = new DataView(zip.buffer);
    expect(view.getUint32(0, true)).toBe(0x04034b50);
    expect(view.getUint16(6, true) & 0x0800).toBe(0x0800);
    expect(view.getUint16(8, true)).toBe(0); // STORE
  });

  it.skipIf(!Bun.which('unzip'))('passa no `unzip -t`', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'clinicare-zip-'));
    try {
      const file = join(directory, 'teste.zip');
      await writeFile(file, await collect(createZipStream(sample)));
      const result = Bun.spawnSync(['unzip', '-t', file]);
      expect(result.stdout.toString()).toContain('No errors detected');
      expect(result.exitCode).toBe(0);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('gera um ZIP vazio válido', async () => {
    expect(Object.keys(new PizZip(await collect(createZipStream([]))).files)).toEqual([]);
  });

  it.each(['', '/etc/passwd', 'C:/x', '../x', 'a/../x', 'a/./x', 'a//x', 'pasta/', '..', 'a\\b', 'a\nb', 'a\u0000b'])('recusa o nome %j', async (name) => {
    await expect(collect(createZipStream([{ name, data: bytes('x') }]))).rejects.toThrow('Nome de arquivo inválido');
  });

  it('recusa nome repetido', async () => {
    await expect(collect(createZipStream([{ name: 'a.txt', data: bytes('1') }, { name: 'a.txt', data: bytes('2') }]))).rejects.toThrow('repetido');
  });

  it('recusa o que exigiria ZIP64 e encerra a origem', async () => {
    const many = tracked(0xffff);
    await expect(drain(createZipStream(many.entries))).rejects.toThrow('ZIP64');
    expect(many.state.closed).toBe(true);
    // O limite de 4 GB é exercitado com um teto reduzido.
    const errors: unknown[] = [];
    await expect(collect(createZipStream(sample, { limits: { entries: 10, bytes: 1000 }, onError: (error) => errors.push(error) }))).rejects.toMatchObject({ code: 'ZIP64_REQUIRED' });
    expect(errors).toHaveLength(1);
  });

  it('só pede a próxima entrada quando quem lê pede, e para ao cancelar', async () => {
    const { state, entries } = tracked(5);
    const reader = createZipStream(entries).getReader();
    await Promise.resolve();
    expect(state.produced).toBe(0);
    await reader.read(); // cabeçalho da primeira entrada
    expect(state.produced).toBe(1);
    await reader.read(); // conteúdo dela
    expect(state.produced).toBe(1);
    await reader.cancel();
    expect(state).toEqual({ produced: 1, closed: true });
  });

  it('cancelar durante uma leitura não pede o que vem depois', async () => {
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const state = { produced: 0, closed: false };
    async function* slow(): AsyncGenerator<ZipEntry> {
      try {
        state.produced += 1;
        started.resolve();
        await release.promise;
        yield { name: 'a.txt', data: bytes('a') };
        state.produced += 1;
        yield { name: 'b.txt', data: bytes('b') };
      } finally {
        state.closed = true;
      }
    }
    const source = slow();
    const reader = createZipStream(source).getReader();
    const pending = reader.read();
    await started.promise;
    await reader.cancel();
    release.resolve();
    expect((await pending).done).toBe(true);
    // Encadeado atrás do encerramento pedido pelo cancelamento.
    expect((await source.next()).done).toBe(true);
    expect(state).toEqual({ produced: 1, closed: true });
  });
});
