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
export const CLINIC_FILE_KINDS = ['logo', 'site', 'modelos-de-contrato'] as const;
export const PATIENT_FILE_KINDS = ['contratos', 'contratos-assinados', 'assinaturas', 'fotos-de-atendimento', 'anexos'] as const;
export type ClinicFileKind = (typeof CLINIC_FILE_KINDS)[number];
export type PatientFileKind = (typeof PATIENT_FILE_KINDS)[number];
export type FileKind = ClinicFileKind | PatientFileKind | 'foto';

/**
 * De quem é o objeto e o que ele é: a chave é o caminho disso no bucket (ADR 0027). Só IDs, nunca nome, CPF ou
 * telefone, porque a chave aparece em URL assinada e em log.
 *
 *   clinicas/<tenantId>/clinica/<tipo>/<uuid>
 *   clinicas/<tenantId>/pacientes/<patientId>/<tipo>/<uuid>
 *   usuarios/<userId>/foto/<uuid>
 *
 * As chaves da 2.0 são só um UUID: continuam sendo lidas e limpas, mas não dizem de quem são nem o que são.
 */
export type ObjectOwner =
  | { tenantId: string; kind: ClinicFileKind; patientId?: never; userId?: never }
  | { tenantId: string; patientId: string; kind: PatientFileKind; userId?: never }
  | { userId: string; kind: 'foto'; tenantId?: never; patientId?: never };

const ID = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}';
const USER = '[\\w-]+';
const ONLY_ID = new RegExp(`^${ID}$`);
const ONLY_USER = new RegExp(`^${USER}$`);
/**
 * Os caminhos de `is_object_key` (migration 0064), com diferenças: aqui os UUIDs também são lidos em maiúsculas e o banco
 * só aceita minúsculas (o sistema só gera minúsculas); sem barra, o banco aceita qualquer texto sem `:`, e aqui só o UUID.
 */
const KEY = new RegExp(`^(?:(?:clinicas/(${ID})/(?:clinica/(${CLINIC_FILE_KINDS.join('|')})|pacientes/(${ID})/(${PATIENT_FILE_KINDS.join('|')}))|usuarios/(${USER})/(foto))/)?(${ID})$`);

/** Um id fora do formato nunca vira pedaço de caminho: viraria outra pasta, ou a raiz de um apagamento. */
function segment(value: string, format: RegExp) {
  if (typeof value !== 'string' || !format.test(value)) throw new Error('Id inválido para a chave do storage.');
  return value;
}
const id = (value: string) => segment(value, ONLY_ID).toLowerCase();

/** Onde começa tudo o que é da clínica, ou da pessoa. A barra no fim não deixa um id alcançar outro que comece igual. */
export const objectKeyPrefix = (owner: { tenantId: string } | { userId: string }) =>
  'tenantId' in owner ? `clinicas/${id(owner.tenantId)}/` : `usuarios/${segment(owner.userId, ONLY_USER)}/`;

function folderOf(owner: ObjectOwner) {
  if (owner.kind === 'foto') return `${objectKeyPrefix({ userId: owner.userId })}foto/`;
  const clinic = objectKeyPrefix({ tenantId: owner.tenantId });
  return (CLINIC_FILE_KINDS as readonly string[]).includes(owner.kind) ? `${clinic}clinica/${owner.kind}/` : `${clinic}pacientes/${id(owner.patientId!)}/${owner.kind}/`;
}

export const newObjectKey = (owner: ObjectOwner) => `${folderOf(owner)}${randomUUID()}`;

/** A chave é exatamente desta pasta? Outro dono, outro tipo ou qualquer coisa a mais no caminho não passam. */
export const ownsObjectKey = (owner: ObjectOwner, key: unknown): key is string => {
  const folder = folderOf(owner);
  return typeof key === 'string' && key.startsWith(folder) && ONLY_ID.test(key.slice(folder.length));
};

export type ParsedObjectKey = {
  /** O UUID final, o único pedaço que identifica o arquivo. */
  id: string;
  /** Nulos na chave antiga. */
  kind: FileKind | null;
  tenantId: string | null;
  patientId: string | null;
  userId: string | null;
};

/** O que o caminho diz. `null` para o que o sistema não gera. */
export function parseObjectKey(key: unknown): ParsedObjectKey | null {
  const match = typeof key === 'string' ? KEY.exec(key) : null;
  if (!match) return null;
  const [, tenantId, clinicKind, patientId, patientKind, userId, userKind, file] = match;
  return {
    id: file!.toLowerCase(),
    kind: (clinicKind ?? patientKind ?? userKind ?? null) as FileKind | null,
    tenantId: tenantId?.toLowerCase() ?? null,
    patientId: patientId?.toLowerCase() ?? null,
    userId: userId ?? null,
  };
}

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

/**
 * Todos os objetos do bucket (ou do prefixo), uma página de cada vez. Cada página tem limite de tempo: um storage que não
 * responde vira erro, em vez de prender quem lista (a medição segura uma trava e uma conexão).
 */
export async function* listObjects(prefix?: string, { pageTimeoutMs = 60_000 } = {}) {
  if (!storage || !bucket) throw new Error('R2 is not configured.');
  let token: string | undefined;
  do {
    const page: ListObjectsV2CommandOutput = await storage.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix, ContinuationToken: token }), { abortSignal: AbortSignal.timeout(pageTimeoutMs) });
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
