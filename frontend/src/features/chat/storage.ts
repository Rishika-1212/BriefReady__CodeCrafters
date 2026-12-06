import { getApiMode } from '../../lib/api';
import { STORAGE_BUCKET, supabase } from '../../lib/supabase';
import type { FileMeta } from '../../types';

export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;

/**
 * Uploads a deliverable to the Supabase Storage bucket `deliverables` under `<serverId>/…`.
 * In demo mode (no reachable backend) the file stays in the browser as an object URL.
 */
export async function uploadDeliverable(serverId: string, file: File): Promise<FileMeta> {
  if (file.size > MAX_UPLOAD_BYTES) throw new Error('Files can be up to 25 MB. Share a link for anything larger.');
  if (supabase && getApiMode() !== 'demo') {
    const safe = file.name.replace(/[^\w.-]+/g, '_');
    const path = `${serverId}/${Date.now()}-${safe}`;
    const { error } = await supabase.storage.from(STORAGE_BUCKET).upload(path, file, { upsert: false, contentType: file.type || undefined });
    if (error) throw new Error(`Upload failed: ${error.message}`);
    const { data } = await supabase.storage.from(STORAGE_BUCKET).createSignedUrl(path, 60 * 60 * 24 * 7);
    return { name: file.name, size: file.size, url: data?.signedUrl ?? null, path };
  }
  return { name: file.name, size: file.size, url: URL.createObjectURL(file) };
}

/** Signed URLs expire, so history re-signs from the stored path when a file is opened. */
export async function resolveFileUrl(meta: FileMeta): Promise<string | null> {
  if (meta.path && supabase) {
    const { data } = await supabase.storage.from(STORAGE_BUCKET).createSignedUrl(meta.path, 60 * 10);
    if (data?.signedUrl) return data.signedUrl;
  }
  return meta.url;
}
