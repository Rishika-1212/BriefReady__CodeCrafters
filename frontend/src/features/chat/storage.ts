import { api, getApiMode } from '../../lib/api';
import { STORAGE_BUCKET, supabase } from '../../lib/supabase';
import type { FileMeta } from '../../types';

export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;

/** File types the bucket accepts (PDF, DOCX, TXT, PNG, JPG/JPEG, WEBP, ZIP); keep in sync with migration 010 and the backend. */
export const UPLOAD_ACCEPT = '.pdf,.docx,.txt,.png,.jpg,.jpeg,.webp,.zip';

/** Browsers leave `file.type` empty for some extensions; the API needs a real MIME type to check it. */
const MIME_BY_EXTENSION: Record<string, string> = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  txt: 'text/plain',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  zip: 'application/zip',
};

export function contentTypeOf(file: File): string {
  if (file.type) return file.type;
  const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
  return MIME_BY_EXTENSION[ext] ?? 'application/octet-stream';
}

/**
 * Uploads a deliverable to the Supabase Storage bucket `deliverables`.
 * Live mode: the API first authorizes the upload (project membership, 25 MB, allowed type, upload rate limit,
 * project quota) and returns a single-use signed upload URL; the bytes then go straight to Storage.
 * In demo mode (no reachable backend) the file stays in the browser as an object URL.
 */
export async function uploadDeliverable(serverId: string, file: File): Promise<FileMeta> {
  if (file.size > MAX_UPLOAD_BYTES) throw new Error('Files can be up to 25 MB. Share a link for anything larger.');
  if (supabase && getApiMode() !== 'demo') {
    const contentType = contentTypeOf(file);
    const slot = await api.uploads.authorize(serverId, { filename: file.name, size: file.size, content_type: contentType });
    const { error } = await supabase.storage.from(slot.bucket).uploadToSignedUrl(slot.path, slot.token, file, { contentType });
    if (error) throw new Error(`Upload failed: ${error.message}`);
    return { name: file.name, size: file.size, url: null, path: slot.path };
  }
  return { name: file.name, size: file.size, url: URL.createObjectURL(file) };
}

/** Best effort: remove an upload whose chat message could not be created (the server sweep is the backstop). */
export async function discardDeliverable(serverId: string, meta: FileMeta): Promise<void> {
  if (!meta.path || !supabase || getApiMode() === 'demo') return;
  try {
    await api.uploads.discard(serverId, meta.path);
  } catch {
    /* the orphan-upload sweep removes it later */
  }
}

/** Signed URLs expire, so history re-signs from the stored path when a file is opened. */
export async function resolveFileUrl(meta: FileMeta): Promise<string | null> {
  if (meta.path && supabase) {
    const { data } = await supabase.storage.from(STORAGE_BUCKET).createSignedUrl(meta.path, 60 * 10);
    if (data?.signedUrl) return data.signedUrl;
  }
  return meta.url;
}
