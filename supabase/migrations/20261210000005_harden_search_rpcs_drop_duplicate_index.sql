-- 5. Hardening: drop duplicate HNSW index and restrict search RPC execution to service_role.
--
-- Why:
--  * Live DB had two identical HNSW indexes on public.drive_file_embeddings:
--      - idx_drive_embeddings_hnsw        (legacy, created before migrations existed)
--      - idx_drive_file_embeddings_hnsw   (defined in migration 2, kept)
--    The duplicate doubles write cost and storage for no benefit.
--  * match_drive_files / match_drive_files_lexical / immutable_unaccent were executable by
--    PUBLIC, anon and authenticated. They are SECURITY INVOKER and the tables have RLS with no
--    policies, so no data leaks today, but that is the only layer of protection. Search is
--    served exclusively by the Next.js server using service_role.
--
-- Idempotent: safe to run on environments where the legacy index never existed.

-- 1. Drop the legacy duplicate index only if the canonical one exists (never leave the table
--    without a vector index).
DO $$
BEGIN
  IF to_regclass('public.idx_drive_file_embeddings_hnsw') IS NOT NULL THEN
    DROP INDEX IF EXISTS public.idx_drive_embeddings_hnsw;
  END IF;
END
$$;

-- 2. Restrict RPC execution to service_role.
REVOKE EXECUTE ON FUNCTION public.match_drive_files(
  text, text, extensions.vector, boolean, integer, text, timestamp with time zone, timestamp with time zone
) FROM PUBLIC, anon, authenticated;

REVOKE EXECUTE ON FUNCTION public.match_drive_files_lexical(
  text, text, text, boolean, integer, text, timestamp with time zone, timestamp with time zone
) FROM PUBLIC, anon, authenticated;

REVOKE EXECUTE ON FUNCTION public.immutable_unaccent(text)
  FROM PUBLIC, anon, authenticated;

-- Explicit grants so service_role keeps access regardless of default privileges.
GRANT EXECUTE ON FUNCTION public.match_drive_files(
  text, text, extensions.vector, boolean, integer, text, timestamp with time zone, timestamp with time zone
) TO service_role;

GRANT EXECUTE ON FUNCTION public.match_drive_files_lexical(
  text, text, text, boolean, integer, text, timestamp with time zone, timestamp with time zone
) TO service_role;

GRANT EXECUTE ON FUNCTION public.immutable_unaccent(text) TO service_role;
