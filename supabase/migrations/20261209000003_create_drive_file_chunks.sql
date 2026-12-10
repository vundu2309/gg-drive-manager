-- 3. Multi-chunk embeddings table for long text documents (300-500 tokens per chunk)
-- Access policy: RLS enabled with NO client policies; accessed server-side via service_role only.

CREATE TABLE IF NOT EXISTS public.drive_file_chunks (
  user_email text NOT NULL,
  file_id text NOT NULL,
  embed_model text NOT NULL,
  chunk_index integer NOT NULL,
  modified_time timestamp with time zone NOT NULL,
  mime_type text NOT NULL DEFAULT ''::text,
  trashed boolean NOT NULL DEFAULT false,
  chunk_text text NOT NULL,
  embedding extensions.vector(1024),
  updated_at timestamp with time zone NOT NULL DEFAULT now(),
  PRIMARY KEY (user_email, file_id, embed_model, chunk_index)
);

CREATE INDEX IF NOT EXISTS idx_drive_file_chunks_lookup
  ON public.drive_file_chunks (user_email, embed_model, file_id);

CREATE INDEX IF NOT EXISTS idx_drive_file_chunks_embedding_hnsw
  ON public.drive_file_chunks
  USING hnsw (embedding extensions.vector_cosine_ops);

ALTER TABLE public.drive_file_chunks ENABLE ROW LEVEL SECURITY;
