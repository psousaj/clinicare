/**
 * Logo da clínica e foto da pessoa (spec B2). O banco guarda só a chave do objeto privado, que nunca sai da API:
 * quem consome recebe uma URL da própria API, versionada para a troca aparecer na hora.
 */
import { createHash } from 'node:crypto';
import type { Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { and, eq } from 'drizzle-orm';
import { authUsers, clinicSites, getDatabase, tenants, userTenantMemberships } from '@clinicare/db';
import type { ClinicSession } from './auth-routes';
import { recordClinicAudit } from './clinic-audit';
import { inspectImage, MAX_IMAGE_BYTES, MAX_IMAGE_SIDE, stripImageMetadata, type ImageInfo, type ImageRejection } from './images';
import { logger } from './logger';
import { deleteObject, downloadObjectBytes, uploadObjectBytes, newObjectKey, type ObjectOwner } from './storage';

export const versionOf = (objectKey: string) => createHash('sha256').update(objectKey).digest('hex').slice(0, 16);

export const photoUrl = (userId: string, objectKey: string | null | undefined) =>
  objectKey ? `/api/users/${encodeURIComponent(userId)}/photo?v=${versionOf(objectKey)}` : null;

/** `path` é a rota que serve a logo a quem vai vê-la: a da sessão ou uma pública. */
export const logoUrl = (objectKey: string | null | undefined, path = '/api/clinic/logo') =>
  objectKey ? `${path}?v=${versionOf(objectKey)}` : null;

const failure = (message: string, status: 400 | 404 | 413 | 503, code: string) => Object.assign(new Error(message), { status, code });
const tooLarge = () => failure('A imagem deve ter no máximo 2 MB.', 413, 'IMAGE_TOO_LARGE');
const notFound = () => failure('Imagem não encontrada.', 404, 'IMAGE_NOT_FOUND');
const unavailable = () => failure('Não foi possível acessar o armazenamento de imagens. Tente novamente.', 503, 'IMAGE_STORAGE_UNAVAILABLE');
const rejections: Record<ImageRejection, (maxSide: number) => Error> = {
  IMAGE_TOO_LARGE: tooLarge,
  IMAGE_UNSUPPORTED: () => failure('Envie uma imagem PNG, JPEG ou WebP.', 400, 'IMAGE_UNSUPPORTED'),
  IMAGE_INVALID: () => failure('O arquivo de imagem está incompleto ou corrompido.', 400, 'IMAGE_INVALID'),
  IMAGE_DIMENSIONS_EXCEEDED: (maxSide) => failure(`A imagem deve ter no máximo ${maxSide} px de largura e de altura.`, 400, 'IMAGE_DIMENSIONS_EXCEEDED'),
};

const errorName = (error: unknown) => (error instanceof Error ? error.name : 'UnknownError');

/** Interrompe o envio acima do limite antes de o corpo inteiro ser lido. O corpo é o próprio arquivo. */
export const imageBodyLimit = bodyLimit({
  maxSize: MAX_IMAGE_BYTES,
  onError: (c) => c.json({ error: tooLarge().message, code: 'IMAGE_TOO_LARGE' }, 413),
});

export async function discardImage(objectKey: string) {
  try {
    await deleteObject(objectKey);
  } catch (error) {
    // Sobra um objeto órfão, sem efeito para quem usa o sistema.
    logger.warn('identity_image.cleanup_failed', { objectKey, errorName: errorName(error) });
  }
}

/** O formato e as dimensões lidos do arquivo, ou o erro que a API devolve para ele. */
export function acceptedImage(bytes: Uint8Array, maxSide = MAX_IMAGE_SIDE) {
  const info = inspectImage(bytes);
  if ('rejection' in info) throw rejections[info.rejection](maxSide);
  if (info.width > maxSide || info.height > maxSide) throw rejections.IMAGE_DIMENSIONS_EXCEEDED(maxSide);
  return info;
}

/** O que será guardado: a imagem aceita, sem metadados (localização, aparelho, data) e conferida de novo. */
export function cleanImage(bytes: Uint8Array, maxSide = MAX_IMAGE_SIDE) {
  const { type } = acceptedImage(bytes, maxSide);
  const clean = stripImageMetadata(bytes, type);
  if (!clean) throw rejections.IMAGE_INVALID(maxSide);
  return { bytes: clean, info: acceptedImage(clean, maxSide) };
}

/** Guarda o arquivo já conferido num objeto privado de nome opaco. */
export async function storeImage(owner: ObjectOwner, bytes: Uint8Array, info: ImageInfo) {
  const objectKey = newObjectKey(owner);
  try {
    await uploadObjectBytes(objectKey, bytes, info.type);
  } catch (error) {
    logger.error('identity_image.upload_failed', { errorName: errorName(error) });
    throw unavailable();
  }
  return objectKey;
}

type Transaction = Parameters<Parameters<ReturnType<typeof getDatabase>['transaction']>[0]>[0];

/**
 * Grava a troca no banco e só então apaga o objeto anterior. `write` trava a linha, grava `objectKey` e devolve a
 * chave que estava lá; se o banco falhar, o objeto novo é apagado e o anterior continua valendo.
 */
async function swap(objectKey: string | null, write: (tx: Transaction) => Promise<string | null>) {
  let previous: string | null;
  try {
    previous = await getDatabase().transaction(write);
  } catch (error) {
    if (objectKey) await discardImage(objectKey);
    throw error;
  }
  if (previous) await discardImage(previous);
}

/** Troca (com `bytes`) ou remove (com `null`) a foto da própria pessoa. */
export async function setOwnPhoto(userId: string, bytes: Uint8Array | null) {
  const image = bytes && cleanImage(bytes);
  const objectKey = image && await storeImage({ userId, kind: 'foto' }, image.bytes, image.info);
  await swap(objectKey, async (tx) => {
    const [current] = await tx.select({ objectKey: authUsers.photoObjectKey }).from(authUsers).where(eq(authUsers.id, userId)).for('no key update');
    await tx.update(authUsers).set({ photoObjectKey: objectKey, updatedAt: new Date() }).where(eq(authUsers.id, userId));
    return current?.objectKey ?? null;
  });
  return { photoUrl: photoUrl(userId, objectKey) };
}

/** Troca ou remove a logo da clínica de quem age, com a auditoria na mesma transação. */
export async function setClinicLogo(actor: ClinicSession, bytes: Uint8Array | null) {
  const image = bytes && cleanImage(bytes);
  const objectKey = image && await storeImage({ tenantId: actor.tenantId, kind: 'logo' }, image.bytes, image.info);
  await swap(objectKey, async (tx) => {
    const [current] = await tx.select({ objectKey: tenants.logoObjectKey }).from(tenants).where(eq(tenants.id, actor.tenantId)).for('no key update');
    const previous = current?.objectKey ?? null;
    if (!objectKey && !previous) return null;
    await tx.update(tenants).set({ logoObjectKey: objectKey, updatedAt: new Date() }).where(eq(tenants.id, actor.tenantId));
    // O fundo medido era o da logo anterior; sem ele o site usa o padrão, legível com qualquer logo.
    await tx.update(clinicSites).set({ logoPlate: null }).where(eq(clinicSites.tenantId, actor.tenantId));
    await recordClinicAudit(tx, { tenantId: actor.tenantId, actorUserId: actor.userId, action: objectKey ? 'clinic.logo.update' : 'clinic.logo.remove', targetType: 'clinic', targetId: actor.tenantId });
    return previous;
  });
  return { logoUrl: logoUrl(objectKey) };
}

/** Entrega o objeto com revalidação obrigatória; quem chama já decidiu que o pedinte pode vê-lo. */
export async function serveImage(c: Context, objectKey: string | null | undefined, name: 'foto' | 'logo', read: (key: string) => Promise<Uint8Array> = downloadObjectBytes) {
  if (!objectKey) throw notFound();
  const etag = `"${versionOf(objectKey)}"`;
  // `no-cache`: o navegador guarda, mas revalida sempre, e a permissão é conferida de novo.
  const headers = { ETag: etag, 'Cache-Control': 'private, no-cache', 'X-Content-Type-Options': 'nosniff' };
  if (c.req.header('if-none-match')?.split(',').some((value) => value.trim().replace(/^W\//, '') === etag)) return c.body(null, 304, headers);
  let bytes: Uint8Array;
  try {
    bytes = await read(objectKey);
  } catch (error) {
    if (errorName(error) === 'NoSuchKey') throw notFound();
    logger.error('identity_image.download_failed', { errorName: errorName(error) });
    throw unavailable();
  }
  const info = inspectImage(bytes);
  if ('rejection' in info) throw notFound();
  return c.body(bytes as Uint8Array<ArrayBuffer>, 200, { ...headers, 'Content-Type': info.type, 'Content-Disposition': `inline; filename="${name}.${info.extension}"` });
}

/** Foto de quem tem vínculo, ativo ou não, com a clínica informada. */
export async function userPhotoResponse(c: Context, tenantId: string, userId: string) {
  const [member] = await getDatabase().select({ objectKey: authUsers.photoObjectKey }).from(userTenantMemberships)
    .innerJoin(authUsers, eq(authUsers.id, userTenantMemberships.userId))
    .where(and(eq(userTenantMemberships.tenantId, tenantId), eq(userTenantMemberships.userId, userId)));
  return serveImage(c, member?.objectKey, 'foto');
}

/**
 * Logo de uma clínica. Quem chama já decidiu que o pedinte pode vê-la: a sessão da própria clínica ou um link
 * público válido (convite hoje; confirmação e site depois).
 */
export async function clinicLogoResponse(c: Context, tenantId: string) {
  const [clinic] = await getDatabase().select({ objectKey: tenants.logoObjectKey }).from(tenants).where(eq(tenants.id, tenantId));
  return serveImage(c, clinic?.objectKey, 'logo');
}
