import { createHash, randomUUID } from 'node:crypto';
import { S3Client, PutObjectCommand, GetObjectCommand, HeadObjectCommand, DeleteObjectCommand, CopyObjectCommand, ListObjectsV2Command, type ListObjectsV2CommandOutput } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { resolveStorageConfig } from './storage-config';

const accessKeyId = process.env.R2_ACCESS_KEY_ID?.trim();
const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY?.trim();
const config = resolveStorageConfig();
const configuredAccessKeyId = config.provider === 'ministack' ? process.env.MINISTACK_ACCESS_KEY_ID?.trim() : accessKeyId;
const configuredSecretAccessKey = config.provider === 'ministack' ? process.env.MINISTACK_SECRET_ACCESS_KEY?.trim() : secretAccessKey;
export const bucket = config.bucket;
export const storage = config.endpoint && configuredAccessKeyId && configuredSecretAccessKey && bucket ? new S3Client({ region: config.region, endpoint: config.endpoint, forcePathStyle: config.forcePathStyle, credentials: { accessKeyId: configuredAccessKeyId, secretAccessKey: configuredSecretAccessKey } }) : null;
/**
 * Dono do objeto, escrito no começo da chave: a clínica ou, na foto de perfil, a pessoa (que pode estar em mais de uma
 * clínica). As chaves anteriores são só um UUID: continuam sendo lidas e limpas, mas não dizem de quem são.
 */
export type ObjectOwner = { tenantId: string } | { userId: string };
/** Também é o prefixo que lista tudo o que o dono tem no bucket. */
export const objectKeyPrefix = (owner: ObjectOwner) => ('tenantId' in owner ? `${owner.tenantId}_` : `user_${owner.userId}_`);
export const newObjectKey = (owner: ObjectOwner) => `${objectKeyPrefix(owner)}${randomUUID()}`;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const ownsObjectKey = (owner: ObjectOwner, key: unknown): key is string => {
  const prefix = objectKeyPrefix(owner);
  return typeof key === 'string' && key.startsWith(prefix) && UUID.test(key.slice(prefix.length));
};

/** A limpeza de órfãos (ADR 0027) só leva o que tem mais que isto: um envio existe antes da linha que o cita. */
export const ORPHAN_MIN_AGE_MS = 24 * 3_600_000;
/** Uma hora antes, para um salvamento em andamento (ou um relógio adiantado no storage) não cruzar o corte acima. */
const SAVE_MAX_AGE_MS = ORPHAN_MIN_AGE_MS - 3_600_000;
export const RESEND_UPLOAD_MESSAGE = 'O arquivo enviado não está mais disponível para salvar. Envie de novo.';

/** O objeto de um envio em duas etapas ainda pode virar registro? Não, se sumiu ou se a limpeza já pode levá-lo. */
export async function isRecentUpload(key: string) {
  try {
    const { LastModified } = await headObject(key);
    return !!LastModified && Date.now() - LastModified.getTime() < SAVE_MAX_AGE_MS;
  } catch (error) {
    if ((error as { name?: string }).name === 'NotFound') return false;
    throw error;
  }
}

/** Todos os objetos do bucket (ou do prefixo), uma página de cada vez. */
export async function* listObjects(prefix?: string) {
  if (!storage || !bucket) throw new Error('R2 is not configured.');
  let token: string | undefined;
  do {
    const page: ListObjectsV2CommandOutput = await storage.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix, ContinuationToken: token }));
    for (const object of page.Contents ?? []) yield { key: object.Key!, lastModified: object.LastModified!, size: object.Size ?? 0 };
    token = page.IsTruncated ? page.NextContinuationToken : undefined;
  } while (token);
}

export const uploadUrl = async (key: string, contentType: string) => {
  if (!storage || !bucket) throw new Error('R2 is not configured.');
  return getSignedUrl(storage, new PutObjectCommand({ Bucket: bucket, Key: key, ContentType: contentType }), { expiresIn: 300 });
};
/** `contentType` e `contentDisposition` valem na resposta do storage, por cima do que foi gravado com o objeto. */
export const downloadUrl = async (key: string, { expiresIn = 3600, contentType, contentDisposition }: { expiresIn?: number; contentType?: string; contentDisposition?: string } = {}) => {
  if (!storage || !bucket) return null;
  return getSignedUrl(storage, new GetObjectCommand({ Bucket: bucket, Key: key, ResponseContentType: contentType, ResponseContentDisposition: contentDisposition }), { expiresIn });
};
export const uploadUrlForPdf = async (key: string) => {
  if (!storage || !bucket) throw new Error('R2 is not configured.');
  return getSignedUrl(storage, new PutObjectCommand({ Bucket: bucket, Key: key, ContentType: 'application/pdf' }), { expiresIn: 300 });
};
export const headObject = async (key: string) => {
  if (!storage || !bucket) throw new Error('R2 is not configured.');
  return storage.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
};

/** Verifies the object uploaded through a presigned URL before it becomes durable catalog data. */
export const verifyPdfObject = async (key: string, expectedHash: string, expectedSize: number) => {
  const metadata = await headObject(key);
  if (metadata.ContentType !== 'application/pdf' || metadata.ContentLength !== expectedSize) return false;
  // HEAD verifies the store's metadata, while reading the bytes verifies the
  // declared digest and prevents a non-PDF object from becoming a document.
  if (!storage || !bucket) throw new Error('R2 is not configured.');
  const response = await storage.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
  if (!response.Body) return false;
  const bytes = await response.Body.transformToByteArray();
  return bytes.byteLength === expectedSize
    && new TextDecoder().decode(bytes.slice(0, 5)) === '%PDF-'
    && createHash('sha256').update(bytes).digest('hex') === expectedHash.toLowerCase();
};

/** Copies an immutable source object to a new opaque key and verifies the copy. */
export const copyVerifiedPdfObject = async (sourceKey: string, destinationKey: string, expectedHash: string, expectedSize: number) => {
  return copyVerifiedObject(sourceKey, destinationKey, expectedHash, expectedSize, 'application/pdf');
};

export const deleteObject = async (key: string) => {
  if (!storage || !bucket) throw new Error('R2 is not configured.');
  await storage.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
};

/** Com `maxBytes`, o objeto maior (pelo tamanho que o storage declara) é recusado antes de o conteúdo ser lido. */
export const downloadObjectBytes = async (key: string, maxBytes?: number) => {
  if (!storage || !bucket) throw new Error('R2 is not configured.');
  const response = await storage.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
  if (!response.Body) throw new Error('Objeto não encontrado.');
  if (maxBytes !== undefined && !(response.ContentLength! <= maxBytes)) {
    // Encerra a conexão: o resto do objeto não é baixado.
    (response.Body as { destroy?: () => void }).destroy?.();
    throw Object.assign(new Error('Stored object is larger than allowed.'), { name: 'ObjectTooLarge' });
  }
  return response.Body.transformToByteArray();
};

export const uploadObjectBytes = async (key: string, bytes: Uint8Array, contentType = 'application/pdf') => {
  if (!storage || !bucket) throw new Error('R2 is not configured.');
  await storage.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: bytes, ContentType: contentType }));
};
export const verifyObjectBytes = async (key: string, expectedHash: string, expectedSize: number) => {
  const bytes = await downloadObjectBytes(key);
  if (bytes.byteLength !== expectedSize || createHash('sha256').update(bytes).digest('hex') !== expectedHash.toLowerCase()) throw new Error('O objeto não corresponde aos metadados persistidos.');
  return bytes;
};

export const uploadUrlForDocument = async (key: string, contentType = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') => {
  if (!storage || !bucket) throw new Error('R2 is not configured.');
  return getSignedUrl(storage, new PutObjectCommand({ Bucket: bucket, Key: key, ContentType: contentType }), { expiresIn: 300 });
};
export const uploadObjectBytesForDocument = async (key: string, bytes: Uint8Array) => uploadObjectBytes(key, bytes, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
export const copyVerifiedObject = async (sourceKey: string, destinationKey: string, expectedHash: string, expectedSize: number, contentType: string) => {
  if (!storage || !bucket) throw new Error('R2 is not configured.');
  await storage.send(new CopyObjectCommand({ Bucket: bucket, Key: destinationKey, CopySource: `${bucket}/${sourceKey}`, ContentType: contentType, MetadataDirective: 'REPLACE' }));
  try {
    if (!await verifyObject(destinationKey, expectedHash, expectedSize, contentType)) throw new Error('Copied object does not match the verified source metadata.');
  } catch (error) {
    await deleteObject(destinationKey).catch(() => undefined);
    throw error;
  }
};
export const verifyObject = async (key: string, expectedHash: string, expectedSize: number, contentType: string) => {
  const metadata = await headObject(key);
  if (metadata.ContentType !== contentType || metadata.ContentLength !== expectedSize) return false;
  const bytes = await downloadObjectBytes(key);
  return bytes.byteLength === expectedSize && createHash('sha256').update(bytes).digest('hex') === expectedHash.toLowerCase();
};
