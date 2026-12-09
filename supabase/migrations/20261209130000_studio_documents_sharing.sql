-- Let a teacher share a studio document (policy, contract, syllabus) with
-- every family on their portal. Off by default: documents start private.
ALTER TABLE studio_documents
  ADD COLUMN shared_with_families boolean NOT NULL DEFAULT false;

CREATE INDEX studio_documents_shared_idx
  ON studio_documents (teacher_id, created_at DESC)
  WHERE shared_with_families;
