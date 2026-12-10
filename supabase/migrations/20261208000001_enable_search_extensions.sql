-- 1. Enable extensions required for hybrid vector + Vietnamese lexical search
-- Idempotent: safe to re-run on existing databases.

CREATE SCHEMA IF NOT EXISTS extensions;

CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA extensions;
CREATE EXTENSION IF NOT EXISTS unaccent WITH SCHEMA extensions;
CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA extensions;

-- Immutable wrapper around extensions.unaccent so it can be used inside
-- STORED generated columns (name_norm, content_tsv).
CREATE OR REPLACE FUNCTION public.immutable_unaccent(text)
RETURNS text
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
STRICT
SET search_path TO 'public', 'extensions'
AS $function$
  SELECT extensions.unaccent('extensions.unaccent', $1);
$function$;
