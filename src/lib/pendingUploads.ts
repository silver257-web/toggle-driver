// Pending uploads (KYC) — stash a picked file on the
// device the moment it is chosen, so a page reload cannot kill
// the upload. Covers every upload in the KYC form: the
// documents (proof of address, insurance, licence photos, ID
// photo) and the selfie video.
//
// Why: on a phone, returning from the camera/photo picker commonly
// reloads the page. The form entries survive that reload now (they
// are remembered in local storage as the driver types), but an
// upload in flight is aborted by the navigation — the file never
// reaches storage and the document shows as "No file uploaded
// yet". Stashing the file in IndexedDB first (local, milliseconds)
// means the upload can resume automatically on the next load.
//
// Also shrinks phone photos before uploading: any image over
// 1 MB is downscaled to max 1600px JPEG (usually a few hundred
// KB), so the upload itself is small and fast. That matters on
// low-memory phones and slow data: uploading a full-size
// 3–8 MB photo takes long enough for the OS to kill the page
// mid-upload, and the file never lands (seen live on a budget
// Android phone, 2026-12-11 — the same upload worked on other
// sites, which shrink photos first, and on an iPhone). Small
// images and PDFs pass through unchanged. The downscale
// happens during the decode (createImageBitmap resize), so the
// full-resolution bitmap is never allocated. HEIC photos —
// which the backend rejects — are converted the same way.
//
// Everything here degrades gracefully and nothing may hang:
// when IndexedDB is unavailable (private mode) or an operation
// takes too long, the stash calls return false / [] and the
// caller falls back to a direct upload, exactly as before. A
// prepare that takes too long falls back to the original file.
// Nothing in this module touches the database.

import type { DocumentType } from './database.types'

const DB_NAME = 'toggle-driver-kyc'
const DB_VERSION = 1
const STORE_NAME = 'pending-uploads'

/** Longest side of a converted photo, in pixels. */
const MAX_PHOTO_DIMENSION = 1600
/** JPEG quality for converted photos. */
const JPEG_QUALITY = 0.85
/** Images larger than this are downscaled before upload, so
 *  the upload is small and fast on slow data / low-memory
 *  phones. Smaller images upload untouched. */
const COMPRESS_OVER_BYTES = 1024 * 1024

/**
 * Race a promise against a timeout. On timeout the fallback
 * value is returned and the original promise is left to finish
 * (or not) in the background — used so a hung IndexedDB write
 * or photo decode can never block an upload forever.
 */
function withTimeout<T>(
  promise: Promise<T>,
  ms: number,
  fallback: T,
): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((resolve) => {
      window.setTimeout(() => resolve(fallback), ms)
    }),
  ])
}

export interface PendingUpload {
  key: string
  userId: string
  driverId: string
  documentType: DocumentType
  fileName: string
  file: Blob
  kind: 'document' | 'video'
}

/** A stashed selfie video waiting for its upload to finish. */
export interface PendingVideo {
  key: string
  userId: string
  fileName: string
  file: Blob
  /**
   * True when the driver confirmed this video ("Use this video"
   * or a picked file, which uploads straight away) — it may be
   * uploaded automatically on the next load. False when it is
   * only a recording waiting for confirmation: it must never
   * be uploaded on its own, only restored as a preview so the
   * driver can confirm or retake it.
   */
  confirmed: boolean
}

function pendingKey(
  userId: string,
  driverId: string,
  documentType: DocumentType,
): string {
  return `${userId}:${driverId}:${documentType}`
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION)
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE_NAME)) {
        request.result.createObjectStore(STORE_NAME, { keyPath: 'key' })
      }
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

function runStore<T>(
  mode: IDBTransactionMode,
  task: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  return openDb().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, mode)
        const request = task(tx.objectStore(STORE_NAME))
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
        tx.oncomplete = () => db.close()
        tx.onerror = () => reject(tx.error)
      }),
  )
}

/**
 * Stash a picked file on the device before uploading it. Returns
 * false when IndexedDB is unavailable — the caller then uploads
 * directly, as before. Bounded at 2 seconds: a hung IndexedDB
 * write must never block the upload itself (seen live on a
 * budget Android phone, where the upload sat on "Uploading…"
 * forever) — after the timeout the caller uploads directly and
 * only loses the reload-resume safety net for that file.
 */
export async function stashPendingUpload(
  userId: string,
  driverId: string,
  documentType: DocumentType,
  file: File,
): Promise<boolean> {
  return withTimeout(
    runStore('readwrite', (store) =>
      store.put({
        key: pendingKey(userId, driverId, documentType),
        userId,
        driverId,
        documentType,
        fileName: file.name,
        file,
        kind: 'document',
      }),
    )
      .then(() => true)
      .catch(() => false),
    2000,
    false,
  )
}

/**
 * Stash a selfie video on the device before uploading it — the
 * same protection as stashPendingUpload, for the verification
 * video (which has no driver document row and is keyed by the
 * signed-in user alone). `confirmed` says whether the driver
 * confirmed this video: a picked file (which uploads straight
 * away) or "Use this video" is confirmed and may be uploaded
 * automatically on the next load; a recording that only stopped
 * is unconfirmed and must only ever be restored as a preview.
 * Returns false when IndexedDB is unavailable.
 */
export async function stashPendingVideo(
  userId: string,
  file: Blob,
  fileName: string,
  confirmed: boolean,
): Promise<boolean> {
  // Bounded like stashPendingUpload (longer, because a video
  // file is large): a hung IndexedDB write must never block
  // the upload itself.
  return withTimeout(
    runStore('readwrite', (store) =>
      store.put({
        key: `${userId}:video`,
        userId,
        driverId: '',
        documentType: 'verification_video',
        fileName,
        file,
        kind: 'video',
        confirmed,
      }),
    )
      .then(() => true)
      .catch(() => false),
    5000,
    false,
  )
}

/** Pending uploads stashed for this driver (this user only). */
export async function listPendingUploads(
  userId: string,
  driverId: string,
): Promise<PendingUpload[]> {
  try {
    // Bounded so a hung IndexedDB read can never hold up the
    // form load — no stash is found and the form opens as usual.
    const all = await withTimeout(
      runStore('readonly', (store) => store.getAll()).catch(() => null),
      3000,
      null,
    )
    const rows = (all ?? []) as Array<{
      key?: unknown
      userId?: unknown
      driverId?: unknown
      documentType?: unknown
      fileName?: unknown
      file?: unknown
      kind?: unknown
    }>
    return rows
      .filter(
        (row) =>
          row.kind === 'document' &&
          row.userId === userId &&
          row.driverId === driverId &&
          typeof row.key === 'string' &&
          typeof row.documentType === 'string' &&
          typeof row.fileName === 'string' &&
          row.file instanceof Blob,
      )
      .map((row) => ({
        key: row.key as string,
        userId: row.userId as string,
        driverId: row.driverId as string,
        documentType: row.documentType as DocumentType,
        fileName: row.fileName as string,
        file: row.file as Blob,
        kind: 'document' as const,
      }))
  } catch {
    return []
  }
}

/** A stashed selfie video for this user, if one is waiting. */
export async function listPendingVideos(
  userId: string,
): Promise<PendingVideo[]> {
  try {
    // Bounded so a hung IndexedDB read can never hold up the
    // form load — no stash is found and the form opens as usual.
    const all = await withTimeout(
      runStore('readonly', (store) => store.getAll()).catch(() => null),
      3000,
      null,
    )
    const rows = (all ?? []) as Array<{
      key?: unknown
      userId?: unknown
      fileName?: unknown
      file?: unknown
      kind?: unknown
      confirmed?: unknown
    }>
    return rows
      .filter(
        (row) =>
          row.kind === 'video' &&
          row.userId === userId &&
          typeof row.key === 'string' &&
          typeof row.fileName === 'string' &&
          row.file instanceof Blob,
      )
      .map((row) => ({
        key: row.key as string,
        userId: row.userId as string,
        fileName: row.fileName as string,
        file: row.file as Blob,
        confirmed: row.confirmed === true,
      }))
  } catch {
    return []
  }
}

export async function clearPendingUpload(
  userId: string,
  driverId: string,
  documentType: DocumentType,
): Promise<void> {
  try {
    await runStore('readwrite', (store) =>
      store.delete(pendingKey(userId, driverId, documentType)),
    )
  } catch {
    // A stale stash is harmless — the next load retries it.
  }
}

/** Drop a stashed selfie video (it uploaded, or was replaced). */
export async function clearPendingVideo(userId: string): Promise<void> {
  try {
    await runStore('readwrite', (store) =>
      store.delete(`${userId}:video`),
    )
  } catch {
    // A stale stash is harmless — the next load retries it.
  }
}

/**
 * True when an upload failure is permanent (the file itself is
 * rejected), so a stashed copy should be dropped instead of
 * retried on every load. Anything else (network, aborted by a
 * reload) is transient and the stash is kept.
 */
export function isPermanentUploadError(err: unknown): boolean {
  const message = err instanceof Error ? err.message : ''
  return (
    message.includes('not accepted') || message.includes('larger than 10 MB')
  )
}

async function decodeImage(
  file: Blob,
): Promise<ImageBitmap | HTMLImageElement> {
  if (typeof createImageBitmap === 'function') {
    try {
      // Downscale DURING the decode, so the full-resolution
      // bitmap is never allocated: decoding a 12–48MP phone
      // photo outright can use hundreds of MB, and on a phone
      // that is enough for the OS to kill the page mid-upload
      // — the page then reloads, the upload resumes, decodes
      // again, and is killed again (the "loads and loads again"
      // loop). Only the width is constrained here; the height
      // scales proportionally.
      return await createImageBitmap(file, {
        resizeWidth: MAX_PHOTO_DIMENSION,
        resizeQuality: 'high',
      })
    } catch {
      // Fall through to the <img> path below.
    }
  }
  const url = URL.createObjectURL(file)
  try {
    const img = new Image()
    img.decoding = 'async'
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve()
      img.onerror = () => reject(new Error('Could not read that image.'))
      img.src = url
    })
    return img
  } finally {
    URL.revokeObjectURL(url)
  }
}

/**
 * Prepare a picked file for upload. PDFs and small images
 * (1 MB or less) pass through unchanged. Larger photos are
 * downscaled to max 1600px JPEG — usually a few hundred KB —
 * so the upload is small and fast enough to finish on slow
 * data and low-memory phones before the OS kills the page
 * mid-upload. HEIC photos are converted the same way (the
 * backend rejects HEIC). The downscale happens during the
 * decode, so the full-resolution bitmap is never allocated.
 * When the photo cannot be decoded — or decoding takes too
 * long on a slow phone — the original file is returned
 * untouched and the existing type/size checks in
 * uploadDriverDocument() decide. This never hangs: a slow
 * decode falls back to the original file after 10 seconds.
 */
export async function prepareDocumentFile(file: File): Promise<File> {
  if (!file.type.startsWith('image/')) return file
  const isJpegOrPng =
    file.type === 'image/jpeg' || file.type === 'image/png'
  if (isJpegOrPng && file.size <= COMPRESS_OVER_BYTES) return file
  return withTimeout(convertPhoto(file), 10000, file)
}

async function convertPhoto(file: File): Promise<File> {
  let source: ImageBitmap | HTMLImageElement
  try {
    source = await decodeImage(file)
  } catch {
    return file
  }
  const width =
    source instanceof ImageBitmap ? source.width : source.naturalWidth
  const height =
    source instanceof ImageBitmap ? source.height : source.naturalHeight
  if (!width || !height) return file
  const scale = Math.min(1, MAX_PHOTO_DIMENSION / Math.max(width, height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(width * scale))
  canvas.height = Math.max(1, Math.round(height * scale))
  const context = canvas.getContext('2d')
  if (!context) return file
  context.drawImage(source, 0, 0, canvas.width, canvas.height)
  if (source instanceof ImageBitmap) source.close()
  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob(resolve, 'image/jpeg', JPEG_QUALITY),
  )
  if (!blob) return file
  // Blank-conversion guard (2026-12-11): on some low-memory
  // Android phones the canvas draw silently produces a solid
  // monochrome image instead of the photo. A real document photo
  // at this size is tens of KB; a blank one compresses to almost
  // nothing. If the result is implausibly small for its
  // dimensions, keep the original photo rather than uploading a
  // blank image.
  if (blob.size < canvas.width * canvas.height * 0.01) return file
  const name = file.name.replace(/\.[^.]*$/, '') || 'photo'
  return new File([blob], `${name}.jpg`, { type: 'image/jpeg' })
}
