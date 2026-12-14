-- BriefReady v2: Storage hardening for the `deliverables` bucket.
--
-- Scope: Storage only. Database write permissions are handled separately in 011_restrict_direct_writes.sql.
--
-- DEPLOY ORDER: apply this AFTER the updated backend and frontend are live and verified. From then on uploads are
-- authorized only by the API (`POST /api/v1/servers/{id}/uploads` -> single-use signed upload URL); a browser still
-- running the old direct-upload code can no longer upload.
--
-- Optional pre-check (the unique index in section 3 fails if two file messages already share one storage path):
--   select metadata ->> 'path' as path, count(*) from public.messages
--    where kind = 'file' group by 1 having count(*) > 1;

-- 1. The bucket enforces the per-file size limit and the MIME allow-list on every upload, signed-URL uploads included.
--    Keep in sync with UPLOAD_MAX_BYTES / UPLOAD_ALLOWED_MIME_TYPES (backend/app/core/config.py) and the browser
--    guess in frontend/src/features/chat/storage.ts.
--    Allowed: PDF, DOCX, TXT, PNG, JPG/JPEG, WEBP, ZIP.
update storage.buckets
   set file_size_limit = 26214400,  -- 25 MB
       allowed_mime_types = array[
         'application/pdf',
         'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
         'text/plain',
         'image/png',
         'image/jpeg',
         'image/webp',
         'application/zip',
         'application/x-zip-compressed'
       ]
 where id = 'deliverables';

-- 2. Remove direct browser uploads. Members can no longer insert straight into the bucket and skip the API's checks
--    (membership, size, type, rate limit, project quota). The signed upload URL issued by the API carries its own
--    authorization. Read access (deliverables_select_server_members) and the delete policy are left as they are.
drop policy if exists deliverables_insert_server_members on storage.objects;

-- 3. A stored object can be attached to at most one chat message.
create unique index if not exists messages_file_path_key
  on public.messages ((metadata ->> 'path'))
  where kind = 'file';
