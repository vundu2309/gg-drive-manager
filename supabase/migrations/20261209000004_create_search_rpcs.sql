-- 4. Hybrid search RPCs: vector (+ chunk max-score merge + SQL filters) & lexical (pg_trgm + tsvector)

CREATE OR REPLACE FUNCTION public.match_drive_files(
  p_user_email text,
  p_embed_model text,
  p_query_embedding extensions.vector,
  p_include_trash boolean DEFAULT false,
  p_match_count integer DEFAULT 60,
  p_mime_prefix text DEFAULT NULL::text,
  p_modified_from timestamp with time zone DEFAULT NULL::timestamp with time zone,
  p_modified_to timestamp with time zone DEFAULT NULL::timestamp with time zone
)
RETURNS TABLE(file_id text, similarity double precision, content_excerpt text)
LANGUAGE sql
STABLE
SET search_path TO 'public', 'extensions'
AS $function$
  WITH file_hits AS (
    SELECT
      e.file_id,
      1 - (e.embedding <=> p_query_embedding) AS similarity,
      e.content_excerpt
    FROM public.drive_file_embeddings e
    WHERE e.user_email = lower(trim(p_user_email))
      AND e.embed_model = p_embed_model
      AND e.embedding IS NOT NULL
      AND (p_include_trash OR e.trashed = false)
      AND (p_mime_prefix IS NULL OR e.mime_type LIKE p_mime_prefix || '%')
      AND (p_modified_from IS NULL OR e.modified_time >= p_modified_from)
      AND (p_modified_to IS NULL OR e.modified_time <= p_modified_to)
    ORDER BY e.embedding <=> p_query_embedding
    LIMIT greatest(1, least(p_match_count, 200))
  ),
  chunk_hits AS (
    SELECT
      c.file_id,
      1 - (c.embedding <=> p_query_embedding) AS similarity,
      c.chunk_text AS content_excerpt
    FROM public.drive_file_chunks c
    WHERE c.user_email = lower(trim(p_user_email))
      AND c.embed_model = p_embed_model
      AND c.embedding IS NOT NULL
      AND (p_include_trash OR c.trashed = false)
      AND (p_mime_prefix IS NULL OR c.mime_type LIKE p_mime_prefix || '%')
      AND (p_modified_from IS NULL OR c.modified_time >= p_modified_from)
      AND (p_modified_to IS NULL OR c.modified_time <= p_modified_to)
    ORDER BY c.embedding <=> p_query_embedding
    LIMIT greatest(1, least(p_match_count * 2, 300))
  ),
  combined AS (
    SELECT * FROM file_hits
    UNION ALL
    SELECT * FROM chunk_hits
  ),
  deduped AS (
    SELECT DISTINCT ON (file_id)
      file_id,
      similarity,
      content_excerpt
    FROM combined
    ORDER BY file_id, similarity DESC
  )
  SELECT file_id, similarity, content_excerpt
  FROM deduped
  ORDER BY similarity DESC
  LIMIT greatest(1, least(p_match_count, 200));
$function$;

CREATE OR REPLACE FUNCTION public.match_drive_files_lexical(
  p_user_email text,
  p_embed_model text,
  p_query text,
  p_include_trash boolean DEFAULT false,
  p_match_count integer DEFAULT 40,
  p_mime_prefix text DEFAULT NULL::text,
  p_modified_from timestamp with time zone DEFAULT NULL::timestamp with time zone,
  p_modified_to timestamp with time zone DEFAULT NULL::timestamp with time zone
)
RETURNS TABLE(file_id text, score double precision, content_excerpt text)
LANGUAGE plpgsql
STABLE
SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  q_norm text := lower(public.immutable_unaccent(coalesce(p_query, '')));
  tsq tsquery := plainto_tsquery('simple', q_norm);
BEGIN
  IF length(trim(q_norm)) < 2 THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT
    e.file_id,
    (
      coalesce(extensions.similarity(e.name_norm, q_norm), 0) * 0.65 +
      coalesce(ts_rank_cd(e.content_tsv, tsq), 0) * 0.35
    )::double precision AS score,
    e.content_excerpt
  FROM public.drive_file_embeddings e
  WHERE e.user_email = lower(trim(p_user_email))
    AND e.embed_model = p_embed_model
    AND (p_include_trash OR e.trashed = false)
    AND (p_mime_prefix IS NULL OR e.mime_type LIKE p_mime_prefix || '%')
    AND (p_modified_from IS NULL OR e.modified_time >= p_modified_from)
    AND (p_modified_to IS NULL OR e.modified_time <= p_modified_to)
    AND (
      e.name_norm % q_norm
      OR e.name_norm ILIKE '%' || q_norm || '%'
      OR (tsq IS NOT NULL AND e.content_tsv @@ tsq)
    )
  ORDER BY score DESC
  LIMIT greatest(1, least(p_match_count, 200));
END;
$function$;
