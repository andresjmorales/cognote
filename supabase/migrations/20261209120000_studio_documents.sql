-- Teacher studio documents: studio policies, contracts, syllabi, handouts.
-- Private to the teacher. Files live in a private bucket under the
-- teacher's own folder; the app serves them through an authenticated route.

CREATE TABLE studio_documents (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  teacher_id        uuid NOT NULL REFERENCES teachers(id) ON DELETE CASCADE,
  title             text NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  description       text NOT NULL DEFAULT '' CHECK (length(description) <= 1000),
  original_filename text NOT NULL,
  storage_path      text NOT NULL,
  mime_type         text NOT NULL,
  byte_size         int NOT NULL CHECK (byte_size > 0),
  sha256            text NOT NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (teacher_id, storage_path),
  UNIQUE (teacher_id, sha256)
);

CREATE INDEX studio_documents_teacher_idx
  ON studio_documents (teacher_id, created_at DESC);

ALTER TABLE studio_documents ENABLE ROW LEVEL SECURITY;

CREATE POLICY studio_documents_teacher ON studio_documents
  FOR ALL USING (teacher_id = auth.uid())
  WITH CHECK (teacher_id = auth.uid());

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE studio_documents
TO authenticated, service_role;

-- Private bucket. 25 MiB hard limit; the app enforces 20 MiB.
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'studio-documents',
  'studio-documents',
  false,
  26214400,
  ARRAY[
    'application/pdf',
    'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.oasis.opendocument.text',
    'application/rtf',
    'application/vnd.apple.pages',
    'text/plain',
    'text/csv',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.ms-excel',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    'image/png',
    'image/jpeg',
    'image/webp'
  ]
)
ON CONFLICT (id) DO NOTHING;

-- Object keys: <teacher-id>/<document-id>/<sanitized-name>
CREATE POLICY studio_documents_storage_select ON storage.objects
  FOR SELECT TO authenticated
  USING (
    bucket_id = 'studio-documents'
    AND (storage.foldername(name))[1] = auth.uid()::text
  );

CREATE POLICY studio_documents_storage_insert ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'studio-documents'
    AND (storage.foldername(name))[1] = auth.uid()::text
  );

CREATE POLICY studio_documents_storage_delete ON storage.objects
  FOR DELETE TO authenticated
  USING (
    bucket_id = 'studio-documents'
    AND (storage.foldername(name))[1] = auth.uid()::text
  );
