-- 2. Main file-level embeddings table with normalized trigram & FTS generated columns
-- Access policy: RLS is enabled with NO anon/authenticated policies; all access goes
-- exclusively through the Next.js server using the Supabase service_role key.

CREATE TABLE IF NOT EXISTS public.drive_file_embeddings (
  user_email text NOT NULL,
  file_id text NOT NULL,
  embed_model text NOT NULL,
  modified_time timestamp with time zone NOT NULL,
  name text NOT NULL,
  mime_type text NOT NULL,
  size bigint NOT NULL DEFAULT 0,
  starred boolean NOT NULL DEFAULT false,
  trashed boolean NOT NULL DEFAULT false,
  content_excerpt text,
  embedding extensions.vector(1024),
  updated_at timestamp with time zone NOT NULL DEFAULT now(),
  name_norm text GENERATED ALWAYS AS (lower(public.immutable_unaccent(name))) STORED,
  content_tsv tsvector GENERATED ALWAYS AS (
    to_tsvector(
      'simple'::regconfig,
      COALESCE(public.immutable_unaccent(name), ''::text) || ' '::text ||
      COALESCE(public.immutable_unaccent(content_excerpt), ''::text)
    )
  ) STORED,
  PRIMARY KEY (user_email, file_id, embed_model)
);

-- Ensure generated columns exist when upgrading an older table
ALTER TABLE public.drive_file_embeddings
  ADD COLUMN IF NOT EXISTS name_norm text
  GENERATED ALWAYS AS (lower(public.immutable_unaccent(name))) STORED;

ALTER TABLE public.drive_file_embeddings
  ADD COLUMN IF NOT EXISTS content_tsv tsvector
  GENERATED ALWAYS AS (
    to_tsvector(
      'simple'::regconfig,
      COALESCE(public.immutable_unaccent(name), ''::text) || ' '::text ||
      COALESCE(public.immutable_unaccent(content_excerpt), ''::text)
    )
  ) STORED;

CREATE INDEX IF NOT EXISTS idx_drive_embeddings_user_model
  ON public.drive_file_embeddings (user_email, embed_model);

CREATE INDEX IF NOT EXISTS idx_drive_file_embeddings_hnsw
  ON public.drive_file_embeddings
  USING hnsw (embedding extensions.vector_cosine_ops);

CREATE INDEX IF NOT EXISTS idx_drive_file_embeddings_name_norm_trgm
  ON public.drive_file_embeddings
  USING gin (name_norm extensions.gin_trgm_ops);

CREATE INDEX IF NOT EXISTS idx_drive_file_embeddings_content_tsv
  ON public.drive_file_embeddings
  USING gin (content_tsv);

ALTER TABLE public.drive_file_embeddings ENABLE ROW LEVEL SECURITY;
