-- Phase 5: Database timeouts & class-files MIME restrictions

DO $$
BEGIN
  ALTER ROLE anon SET statement_timeout = '3s';
  ALTER ROLE authenticated SET statement_timeout = '8s';
  ALTER ROLE anon SET idle_in_transaction_session_timeout = '15s';
  ALTER ROLE authenticated SET idle_in_transaction_session_timeout = '15s';
EXCEPTION WHEN insufficient_privilege THEN
  NULL;
END;
$$;

-- Allow longer timeout for bulk roster import
ALTER FUNCTION public.import_roster(uuid, jsonb, boolean, integer)
  SET statement_timeout = '30s';

-- Restrict class-files bucket MIME types
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'storage' AND table_name = 'buckets'
  ) THEN
    BEGIN
      UPDATE storage.buckets
      SET
        public = false,
        allowed_mime_types = ARRAY[
          'application/pdf',
          'image/png',
          'image/jpeg',
          'image/webp',
          'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          'application/vnd.openxmlformats-officedocument.presentationml.presentation',
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          'text/plain',
          'text/markdown',
          'text/csv',
          'application/zip',
          'application/x-zip-compressed'
        ]
      WHERE id = 'class-files';
    EXCEPTION WHEN insufficient_privilege THEN
      NULL;
    END;
  END IF;
END $$;
