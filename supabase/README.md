# Supabase Migrations (AI Search & Indexing)

Thư mục `supabase/migrations/` chứa toàn bộ lược đồ SQL có phiên bản và idempotent cho tính năng tìm kiếm lai (pgvector + pg_trgm + tsvector + chunking).

## Thứ tự áp dụng

1. `20261208000001_enable_search_extensions.sql` — bật `vector`, `unaccent`, `pg_trgm` và hàm `immutable_unaccent`.
2. `20261208000002_create_drive_file_embeddings.sql` — bảng `drive_file_embeddings`, cột sinh `name_norm` & `content_tsv`, các chỉ mục HNSW/GIN và bật RLS (chỉ truy cập server-side qua `service_role`).
3. `20261209000003_create_drive_file_chunks.sql` — bảng `drive_file_chunks` cho tài liệu dài (300–500 token/chunk) và chỉ mục HNSW.
4. `20261209000004_create_search_rpcs.sql` — hai RPC `match_drive_files` (vector + gộp điểm chunk + lọc SQL) và `match_drive_files_lexical` (`pg_trgm` + `tsvector`).
5. `20261210000005_harden_search_rpcs_drop_duplicate_index.sql` — xóa chỉ mục HNSW trùng `idx_drive_embeddings_hnsw` (chỉ khi chỉ mục chuẩn đã tồn tại) và thu hồi quyền `EXECUTE` của `PUBLIC`/`anon`/`authenticated` trên 3 hàm, chỉ giữ `service_role`.

## Cách áp dụng lên môi trường mới

### Cách 1: Dùng Supabase CLI
```bash
supabase link --project-ref <your-project-ref>
supabase db push
```

### Cách 2: Dán trực tiếp trong Supabase Dashboard → SQL Editor
Chạy lần lượt 5 file theo đúng thứ tự số tiền tố thời gian ở trên (mọi câu lệnh đều idempotent với `IF NOT EXISTS` / `CREATE OR REPLACE`).

## Cách kiểm tra sau khi chạy

```sql
-- 1. Kiểm tra extension
SELECT extname, extversion FROM pg_extension
WHERE extname IN ('vector', 'unaccent', 'pg_trgm');

-- 2. Kiểm tra chỉ mục trên 2 bảng
SELECT tablename, indexname FROM pg_indexes
WHERE schemaname = 'public'
  AND tablename IN ('drive_file_embeddings', 'drive_file_chunks')
ORDER BY tablename, indexname;

-- 3. Kiểm tra 3 hàm RPC/helper (và quyền thực thi: chỉ còn service_role)
SELECT proname FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
  AND proname IN ('immutable_unaccent', 'match_drive_files', 'match_drive_files_lexical');
```

## Bảo mật (RLS)
Cả `drive_file_embeddings` và `drive_file_chunks` đều bật `ROW LEVEL SECURITY` và **không** khai báo policy cho `anon` / `authenticated`. Mọi truy vấn chỉ đi qua server Next.js sử dụng `SUPABASE_SECRET_KEY` (`service_role`).

## Kiểm tra sau migration 5

```sql
-- Chỉ còn 1 chỉ mục HNSW trên drive_file_embeddings
SELECT indexname FROM pg_indexes
WHERE schemaname = 'public' AND tablename = 'drive_file_embeddings' AND indexdef ILIKE '%hnsw%';

-- Quyền thực thi RPC: chỉ service_role (và chủ sở hữu)
SELECT routine_name, grantee
FROM information_schema.routine_privileges
WHERE routine_schema = 'public'
  AND routine_name IN ('match_drive_files', 'match_drive_files_lexical', 'immutable_unaccent')
ORDER BY routine_name, grantee;
```
