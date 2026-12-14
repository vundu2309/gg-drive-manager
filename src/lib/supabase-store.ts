import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { decryptJson, encryptJson } from "@/lib/crypto";
import type { StoredAiConfig } from "@/lib/ai-config";
import type { AiProviderId, AiSearchResponse, UserRole } from "@/types/drive";

export interface AccountPreferencesRecord {
  safeMode: boolean;
  layoutMode: "grid" | "list";
  aiConfig: StoredAiConfig | null;
}

export interface PersistedAiTurn {
  id: string;
  query: string;
  response: AiSearchResponse;
  createdAt: string;
}

export interface StoredGoogleTokens {
  accessToken: string;
  refreshToken?: string;
  expiryDate?: number;
  driveEmail?: string;
}

export type AiSyncJobStatus =
  | "idle"
  | "running"
  | "completed"
  | "failed"
  | "cancelled";

export interface AiSyncJobRecord {
  userEmail: string;
  runId: string | null;
  status: AiSyncJobStatus;
  stage: string;
  percent: number;
  message: string;
  totalFiles: number;
  syncedFiles: number;
  totalMedia: number;
  analyzedMedia: number;
  error: string | null;
  startedAt: string;
  updatedAt: string;
}

export interface AppUserRecord {
  id: string;
  username: string | null;
  email: string | null;
  passwordHash: string | null;
  displayName: string;
  avatarUrl: string | null;
  googleSub: string | null;
  role: UserRole;
  isActive: boolean;
  safeMode: boolean;
  layoutMode: "grid" | "list";
  createdAt: string;
  updatedAt: string;
}

export interface WorkspaceConfigRecord {
  ownerEmail: string;
  googleTokens: StoredGoogleTokens | null;
  aiConfig: StoredAiConfig | null;
  updatedAt: string;
}

function mapAppUserRow(row: Record<string, unknown>): AppUserRecord {
  return {
    id: String(row.id),
    username: row.username ? String(row.username) : null,
    email: row.email ? String(row.email) : null,
    passwordHash: row.password_hash ? String(row.password_hash) : null,
    displayName: String(row.display_name || "User"),
    avatarUrl: row.avatar_url ? String(row.avatar_url) : null,
    googleSub: row.google_sub ? String(row.google_sub) : null,
    role: row.role === "admin" ? "admin" : "member",
    isActive: row.is_active !== false,
    safeMode: Boolean(row.safe_mode),
    layoutMode: row.layout_mode === "list" ? "list" : "grid",
    createdAt: String(row.created_at || new Date().toISOString()),
    updatedAt: String(row.updated_at || new Date().toISOString()),
  };
}

let cachedClient: SupabaseClient | null = null;

function getSupabaseServerKey(): string {
  return (
    process.env.SUPABASE_SECRET_KEY ||
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    ""
  ).trim();
}

export function isSupabaseConfigured(): boolean {
  return Boolean(
    (process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL)?.trim() &&
      getSupabaseServerKey()
  );
}

function getSupabaseAdmin(): SupabaseClient | null {
  if (!isSupabaseConfigured()) return null;
  if (!cachedClient) {
    const url = (
      process.env.SUPABASE_URL ||
      process.env.NEXT_PUBLIC_SUPABASE_URL ||
      ""
    ).trim();
    cachedClient = createClient(url, getSupabaseServerKey(), {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }
  return cachedClient;
}

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export const supabaseStore = {
  isConfigured: isSupabaseConfigured,

  async getAccountSettings(
    email: string
  ): Promise<AccountPreferencesRecord | null> {
    const db = getSupabaseAdmin();
    if (!db || !email) return null;

    const { data, error } = await db
      .from("account_settings")
      .select("safe_mode, layout_mode, ai_provider, ai_config_encrypted")
      .eq("user_email", normalizeEmail(email))
      .maybeSingle();

    if (error || !data) return null;

    const decryptedAi = data.ai_config_encrypted
      ? decryptJson<StoredAiConfig>(data.ai_config_encrypted)
      : null;

    return {
      safeMode: Boolean(data.safe_mode),
      layoutMode: data.layout_mode === "list" ? "list" : "grid",
      aiConfig: decryptedAi
        ? {
            ...decryptedAi,
            provider: (data.ai_provider as AiProviderId) || decryptedAi.provider,
          }
        : null,
    };
  },

  async upsertAccountSettings(
    email: string,
    patch: {
      safeMode?: boolean;
      layoutMode?: "grid" | "list";
      aiConfig?: StoredAiConfig;
    }
  ): Promise<boolean> {
    const db = getSupabaseAdmin();
    if (!db || !email) return false;

    const existing = await this.getAccountSettings(email);
    const mergedAi = patch.aiConfig ?? existing?.aiConfig ?? null;

    const payload: Record<string, unknown> = {
      user_email: normalizeEmail(email),
      safe_mode: patch.safeMode ?? existing?.safeMode ?? false,
      layout_mode: patch.layoutMode ?? existing?.layoutMode ?? "grid",
      ai_provider: mergedAi?.provider ?? "none",
      ai_config_encrypted: mergedAi ? encryptJson(mergedAi) : null,
      updated_at: new Date().toISOString(),
    };

    const { error } = await db
      .from("account_settings")
      .upsert(payload, { onConflict: "user_email" });

    if (error) {
      console.error("Supabase upsertAccountSettings error:", error);
      return false;
    }
    return true;
  },

  async getAiHistory(email: string, limit = 30): Promise<PersistedAiTurn[]> {
    const db = getSupabaseAdmin();
    if (!db || !email) return [];

    const { data, error } = await db
      .from("ai_chat_messages")
      .select(
        "id, query, answer, interpreted_intent, explanation, provider, model, used_embeddings, total_scanned, matched_items, created_at"
      )
      .eq("user_email", normalizeEmail(email))
      .order("created_at", { ascending: false })
      .limit(limit);

    if (error || !data) return [];

    return data
      .reverse()
      .map((row) => ({
        id: String(row.id),
        query: String(row.query),
        createdAt: String(row.created_at),
        response: {
          query: String(row.query),
          answer: row.answer ? String(row.answer) : undefined,
          interpretedIntent: String(row.interpreted_intent || ""),
          explanation: String(row.explanation || ""),
          provider: (row.provider as AiProviderId) || "gemini",
          model: String(row.model || ""),
          usedEmbeddings: Boolean(row.used_embeddings),
          totalScanned: Number(row.total_scanned || 0),
          items: Array.isArray(row.matched_items) ? row.matched_items : [],
        },
      }));
  },

  async appendAiHistory(
    email: string,
    response: AiSearchResponse
  ): Promise<boolean> {
    const db = getSupabaseAdmin();
    if (!db || !email) return false;

    // Strip large inline previewContent before storing in JSONB
    const compactMatches = response.items.map((item) => ({
      ...item,
      previewContent: undefined,
    }));

    const { error } = await db.from("ai_chat_messages").insert({
      user_email: normalizeEmail(email),
      query: response.query,
      answer: response.answer || null,
      interpreted_intent: response.interpretedIntent,
      explanation: response.explanation,
      provider: response.provider,
      model: response.model,
      used_embeddings: response.usedEmbeddings,
      total_scanned: response.totalScanned,
      matched_items: compactMatches,
    });

    if (error) {
      console.error("Supabase appendAiHistory error:", error);
      return false;
    }
    return true;
  },

  async clearAiHistory(email: string): Promise<boolean> {
    const db = getSupabaseAdmin();
    if (!db || !email) return false;

    const { error } = await db
      .from("ai_chat_messages")
      .delete()
      .eq("user_email", normalizeEmail(email));

    if (error) {
      console.error("Supabase clearAiHistory error:", error);
      return false;
    }
    return true;
  },

  async getIndexedFileTimestamps(
    email: string,
    embedModel: string,
    fileIds?: string[]
  ): Promise<Map<string, string>> {
    const map = new Map<string, string>();
    const db = getSupabaseAdmin();
    if (!db || !email) return map;

    const normalizedEmail = normalizeEmail(email);
    if (fileIds && fileIds.length > 0) {
      for (let i = 0; i < fileIds.length; i += 200) {
        const chunk = fileIds.slice(i, i + 200);
        const { data, error } = await db
          .from("drive_file_embeddings")
          .select("file_id, modified_time")
          .eq("user_email", normalizedEmail)
          .eq("embed_model", embedModel)
          .in("file_id", chunk)
          .not("embedding", "is", null);

        if (error || !data) continue;
        for (const row of data) {
          map.set(String(row.file_id), String(row.modified_time));
        }
      }
      return map;
    }

    const { data, error } = await db
      .from("drive_file_embeddings")
      .select("file_id, modified_time")
      .eq("user_email", normalizedEmail)
      .eq("embed_model", embedModel)
      .not("embedding", "is", null);

    if (error || !data) return map;
    for (const row of data) {
      map.set(String(row.file_id), String(row.modified_time));
    }
    return map;
  },

  async getExistingExcerptsMap(
    email: string,
    fileIds?: string[]
  ): Promise<Map<string, string>> {
    const map = new Map<string, string>();
    const db = getSupabaseAdmin();
    if (!db || !email) return map;

    const normalizedEmail = normalizeEmail(email);
    if (fileIds && fileIds.length > 0) {
      for (let i = 0; i < fileIds.length; i += 200) {
        const chunk = fileIds.slice(i, i + 200);
        const { data, error } = await db
          .from("drive_file_embeddings")
          .select("file_id, content_excerpt, updated_at")
          .eq("user_email", normalizedEmail)
          .in("file_id", chunk)
          .not("content_excerpt", "is", null)
          .neq("content_excerpt", "")
          .not("content_excerpt", "like", "[Voyage Multimodal%")
          .order("updated_at", { ascending: false });

        if (error || !data) continue;
        for (const row of data) {
          const text = String(row.content_excerpt || "").trim();
          if (!text) continue;
          const key = String(row.file_id);
          if (!map.has(key)) {
            map.set(key, text);
          }
        }
      }
      return map;
    }

    const { data, error } = await db
      .from("drive_file_embeddings")
      .select("file_id, content_excerpt, updated_at")
      .eq("user_email", normalizedEmail)
      .not("content_excerpt", "is", null)
      .neq("content_excerpt", "")
      .not("content_excerpt", "like", "[Voyage Multimodal%")
      .order("updated_at", { ascending: false });

    if (error || !data) return map;
    for (const row of data) {
      const text = String(row.content_excerpt || "").trim();
      if (!text) continue;
      const key = String(row.file_id);
      // Most recently updated excerpt wins (so user corrections always take priority)
      if (!map.has(key)) {
        map.set(key, text);
      }
    }
    return map;
  },

  async getCaptionedFileIds(
    email: string,
    embedModel: string,
    requireRichCaption = false
  ): Promise<Set<string>> {
    const set = new Set<string>();
    const db = getSupabaseAdmin();
    if (!db || !email) return set;

    const { data, error } = await db
      .from("drive_file_embeddings")
      .select("file_id, content_excerpt")
      .eq("user_email", normalizeEmail(email))
      .eq("embed_model", embedModel)
      .not("content_excerpt", "is", null)
      .neq("content_excerpt", "");

    if (error || !data) return set;
    for (const row of data) {
      const excerpt = String(row.content_excerpt || "");
      if (requireRichCaption && excerpt.startsWith("[Voyage Multimodal")) {
        continue;
      }
      set.add(String(row.file_id));
    }
    return set;
  },

  async upsertDriveEmbeddings(
    email: string,
    embedModel: string,
    rows: Array<{
      fileId: string;
      modifiedTime: string;
      name: string;
      mimeType: string;
      size: number;
      starred: boolean;
      trashed: boolean;
      contentExcerpt?: string | null;
      embedding: number[];
    }>
  ): Promise<number> {
    const db = getSupabaseAdmin();
    if (!db || !email || rows.length === 0) return 0;

    // Only persist 1024-dim vectors matching extensions.vector(1024)
    const valid = rows.filter((r) => r.embedding.length === 1024);
    if (valid.length === 0) return 0;

    const normalizedEmail = normalizeEmail(email);
    const nowIso = new Date().toISOString();
    let upserted = 0;

    for (let i = 0; i < valid.length; i += 100) {
      const batch = valid.slice(i, i + 100).map((r) => ({
        user_email: normalizedEmail,
        file_id: r.fileId,
        embed_model: embedModel,
        modified_time: r.modifiedTime,
        name: r.name.replace(/\u0000/g, ""),
        mime_type: r.mimeType,
        size: r.size,
        starred: r.starred,
        trashed: r.trashed,
        ...(r.contentExcerpt !== undefined
          ? {
              content_excerpt:
                typeof r.contentExcerpt === "string"
                  ? r.contentExcerpt.replace(/\u0000/g, "")
                  : r.contentExcerpt,
            }
          : {}),
        embedding: `[${r.embedding.join(",")}]`,
        updated_at: nowIso,
      }));

      const { error } = await db
        .from("drive_file_embeddings")
        .upsert(batch, { onConflict: "user_email,file_id,embed_model" });

      if (error) {
        console.error("Supabase upsertDriveEmbeddings error:", error);
        break;
      }
      upserted += batch.length;
    }

    return upserted;
  },

  async upsertDriveChunks(
    email: string,
    embedModel: string,
    rows: Array<{
      fileId: string;
      chunkIndex: number;
      modifiedTime: string;
      mimeType: string;
      trashed: boolean;
      chunkText: string;
      embedding: number[];
    }>
  ): Promise<number> {
    const db = getSupabaseAdmin();
    if (!db || !email || rows.length === 0) return 0;

    const valid = rows.filter((r) => r.embedding.length === 1024);
    if (valid.length === 0) return 0;

    const normalizedEmail = normalizeEmail(email);
    const nowIso = new Date().toISOString();
    const touchedFileIds = Array.from(new Set(valid.map((r) => r.fileId)));

    // Remove stale chunks for updated files so shrunk documents don't retain orphan chunks
    for (let i = 0; i < touchedFileIds.length; i += 100) {
      await db
        .from("drive_file_chunks")
        .delete()
        .eq("user_email", normalizedEmail)
        .eq("embed_model", embedModel)
        .in("file_id", touchedFileIds.slice(i, i + 100));
    }

    let upserted = 0;
    for (let i = 0; i < valid.length; i += 100) {
      const batch = valid.slice(i, i + 100).map((r) => ({
        user_email: normalizedEmail,
        file_id: r.fileId,
        embed_model: embedModel,
        chunk_index: r.chunkIndex,
        modified_time: r.modifiedTime,
        mime_type: r.mimeType,
        trashed: r.trashed,
        chunk_text: r.chunkText.replace(/\u0000/g, ""),
        embedding: `[${r.embedding.join(",")}]`,
        updated_at: nowIso,
      }));

      const { error } = await db
        .from("drive_file_chunks")
        .upsert(batch, {
          onConflict: "user_email,file_id,embed_model,chunk_index",
        });

      if (error) {
        console.error("Supabase upsertDriveChunks error:", error);
        break;
      }
      upserted += batch.length;
    }

    return upserted;
  },

  async matchDriveFilesByVectorWithStatus(
    email: string,
    embedModel: string,
    queryEmbedding: number[],
    includeTrash = false,
    matchCount = 120,
    filters?: {
      mimePrefix?: string | null;
      modifiedFrom?: string | null;
      modifiedTo?: string | null;
    }
  ): Promise<{
    results: Array<{
      fileId: string;
      similarity: number;
      contentExcerpt: string | null;
    }>;
    degraded: boolean;
    error?: string;
  }> {
    const db = getSupabaseAdmin();
    if (!db || !email || queryEmbedding.length !== 1024) {
      return { results: [], degraded: false };
    }

    const { data, error } = await db.rpc("match_drive_files", {
      p_user_email: normalizeEmail(email),
      p_embed_model: embedModel,
      p_query_embedding: `[${queryEmbedding.join(",")}]`,
      p_include_trash: includeTrash,
      p_match_count: matchCount,
      p_mime_prefix: filters?.mimePrefix ?? null,
      p_modified_from: filters?.modifiedFrom ?? null,
      p_modified_to: filters?.modifiedTo ?? null,
    });

    if (error || !Array.isArray(data)) {
      const errMsg = error?.message || "Invalid response from match_drive_files RPC";
      console.error("Supabase match_drive_files RPC error:", error || errMsg);
      return { results: [], degraded: true, error: errMsg };
    }

    return {
      degraded: false,
      results: data.map(
        (row: {
          file_id: string;
          similarity: number;
          content_excerpt?: string | null;
        }) => ({
          fileId: String(row.file_id),
          similarity: Math.max(0, Number(row.similarity) || 0),
          contentExcerpt: row.content_excerpt ? String(row.content_excerpt) : null,
        })
      ),
    };
  },

  async matchDriveFilesByVector(
    email: string,
    embedModel: string,
    queryEmbedding: number[],
    includeTrash = false,
    matchCount = 120,
    filters?: {
      mimePrefix?: string | null;
      modifiedFrom?: string | null;
      modifiedTo?: string | null;
    }
  ): Promise<
    Array<{ fileId: string; similarity: number; contentExcerpt: string | null }>
  > {
    const { results } = await this.matchDriveFilesByVectorWithStatus(
      email,
      embedModel,
      queryEmbedding,
      includeTrash,
      matchCount,
      filters
    );
    return results;
  },

  async matchDriveFilesLexicalWithStatus(
    email: string,
    embedModel: string,
    query: string,
    includeTrash = false,
    matchCount = 40,
    filters?: {
      mimePrefix?: string | null;
      modifiedFrom?: string | null;
      modifiedTo?: string | null;
    }
  ): Promise<{
    results: Array<{
      fileId: string;
      score: number;
      contentExcerpt: string | null;
    }>;
    degraded: boolean;
    error?: string;
  }> {
    const db = getSupabaseAdmin();
    if (!db || !email || !query.trim()) {
      return { results: [], degraded: false };
    }

    const { data, error } = await db.rpc("match_drive_files_lexical", {
      p_user_email: normalizeEmail(email),
      p_embed_model: embedModel,
      p_query: query.trim(),
      p_include_trash: includeTrash,
      p_match_count: matchCount,
      p_mime_prefix: filters?.mimePrefix ?? null,
      p_modified_from: filters?.modifiedFrom ?? null,
      p_modified_to: filters?.modifiedTo ?? null,
    });

    if (error || !Array.isArray(data)) {
      const errMsg =
        error?.message || "Invalid response from match_drive_files_lexical RPC";
      console.error("Supabase match_drive_files_lexical RPC error:", error || errMsg);
      return { results: [], degraded: true, error: errMsg };
    }

    return {
      degraded: false,
      results: data.map(
        (row: {
          file_id: string;
          score: number;
          content_excerpt?: string | null;
        }) => ({
          fileId: String(row.file_id),
          score: Math.max(0, Number(row.score) || 0),
          contentExcerpt: row.content_excerpt ? String(row.content_excerpt) : null,
        })
      ),
    };
  },

  async matchDriveFilesLexical(
    email: string,
    embedModel: string,
    query: string,
    includeTrash = false,
    matchCount = 40,
    filters?: {
      mimePrefix?: string | null;
      modifiedFrom?: string | null;
      modifiedTo?: string | null;
    }
  ): Promise<
    Array<{ fileId: string; score: number; contentExcerpt: string | null }>
  > {
    const { results } = await this.matchDriveFilesLexicalWithStatus(
      email,
      embedModel,
      query,
      includeTrash,
      matchCount,
      filters
    );
    return results;
  },

  async updateContentExcerpt(
    email: string,
    embedModel: string,
    fileId: string,
    excerpt: string
  ): Promise<void> {
    const db = getSupabaseAdmin();
    if (!db || !email || !excerpt) return;

    await db
      .from("drive_file_embeddings")
      .update({
        content_excerpt: excerpt.slice(0, 12000),
        updated_at: new Date().toISOString(),
      })
      .eq("user_email", normalizeEmail(email))
      .eq("file_id", fileId)
      .eq("embed_model", embedModel);
  },

  async getFileExcerpt(email: string, fileId: string): Promise<string | null> {
    const db = getSupabaseAdmin();
    if (!db || !email || !fileId) return null;

    const { data, error } = await db
      .from("drive_file_embeddings")
      .select("content_excerpt")
      .eq("user_email", normalizeEmail(email))
      .eq("file_id", fileId)
      .not("content_excerpt", "is", null)
      .order("updated_at", { ascending: false })
      .limit(5);

    if (error || !data || data.length === 0) return null;
    for (const row of data) {
      const text = typeof row.content_excerpt === "string" ? row.content_excerpt.trim() : "";
      if (text && !text.startsWith("[Voyage Multimodal")) {
        return text;
      }
    }
    return null;
  },

  async syncFileMetadataInIndex(
    email: string,
    fileId: string,
    patch: { name?: string; trashed?: boolean }
  ): Promise<void> {
    const db = getSupabaseAdmin();
    if (!db || !email || !fileId) return;

    const embPatch: Record<string, unknown> = {
      updated_at: new Date().toISOString(),
    };
    const chunkPatch: Record<string, unknown> = {
      updated_at: new Date().toISOString(),
    };
    if (typeof patch.name === "string" && patch.name.trim()) {
      embPatch.name = patch.name.trim();
      chunkPatch.name = patch.name.trim();
    }
    if (typeof patch.trashed === "boolean") {
      embPatch.trashed = patch.trashed;
      chunkPatch.trashed = patch.trashed;
    }
    if (Object.keys(embPatch).length <= 1) return;

    const normalized = normalizeEmail(email);
    await Promise.all([
      db
        .from("drive_file_embeddings")
        .update(embPatch)
        .eq("user_email", normalized)
        .eq("file_id", fileId),
      db
        .from("drive_file_chunks")
        .update(chunkPatch)
        .eq("user_email", normalized)
        .eq("file_id", fileId),
    ]);
  },

  async deleteFileFromIndex(email: string, fileId: string): Promise<void> {
    const db = getSupabaseAdmin();
    if (!db || !email || !fileId) return;

    const normalized = normalizeEmail(email);
    await Promise.all([
      db
        .from("drive_file_embeddings")
        .delete()
        .eq("user_email", normalized)
        .eq("file_id", fileId),
      db
        .from("drive_file_chunks")
        .delete()
        .eq("user_email", normalized)
        .eq("file_id", fileId),
    ]);
  },

  async pruneOrphanEmbeddings(
    email: string,
    validFileIds: string[]
  ): Promise<number> {
    const db = getSupabaseAdmin();
    if (!db || !email || validFileIds.length === 0) return 0;

    const normalized = normalizeEmail(email);
    const validSet = new Set(validFileIds);

    // Collect distinct indexed file_ids for this user
    const orphanIds = new Set<string>();
    let offset = 0;
    const PAGE = 1000;
    while (offset < 25_000) {
      const { data, error } = await db
        .from("drive_file_embeddings")
        .select("file_id")
        .eq("user_email", normalized)
        .range(offset, offset + PAGE - 1);
      if (error || !data || data.length === 0) break;
      for (const row of data) {
        const fid = String(row.file_id || "");
        if (fid && !validSet.has(fid)) orphanIds.add(fid);
      }
      if (data.length < PAGE) break;
      offset += PAGE;
    }

    const toDelete = Array.from(orphanIds);
    if (toDelete.length === 0) return 0;

    for (let i = 0; i < toDelete.length; i += 200) {
      const batch = toDelete.slice(i, i + 200);
      await Promise.all([
        db
          .from("drive_file_embeddings")
          .delete()
          .eq("user_email", normalized)
          .in("file_id", batch),
        db
          .from("drive_file_chunks")
          .delete()
          .eq("user_email", normalized)
          .in("file_id", batch),
      ]);
    }
    return toDelete.length;
  },

  async saveGoogleTokens(
    email: string,
    tokens: StoredGoogleTokens
  ): Promise<boolean> {
    const db = getSupabaseAdmin();
    if (!db || !email || !tokens.accessToken) return false;

    const normalized = normalizeEmail(email);
    // Preserve existing refreshToken and driveEmail if the new payload omits them
    let merged: StoredGoogleTokens = { ...tokens };
    if (!merged.refreshToken || !merged.driveEmail) {
      const existing = await this.getGoogleTokens(normalized);
      if (existing) {
        if (!merged.refreshToken && existing.refreshToken) {
          merged = { ...merged, refreshToken: existing.refreshToken };
        }
        if (!merged.driveEmail && existing.driveEmail) {
          merged = { ...merged, driveEmail: existing.driveEmail };
        }
      }
    }

    const encrypted = encryptJson(merged);
    const { error } = await db.from("account_settings").upsert(
      {
        user_email: normalized,
        google_tokens_encrypted: encrypted,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "user_email" }
    );
    if (error) {
      console.error("Supabase saveGoogleTokens error:", error);
      return false;
    }
    return true;
  },

  async getGoogleTokens(email: string): Promise<StoredGoogleTokens | null> {
    const db = getSupabaseAdmin();
    if (!db || !email) return null;

    const { data, error } = await db
      .from("account_settings")
      .select("google_tokens_encrypted")
      .eq("user_email", normalizeEmail(email))
      .maybeSingle();

    if (error || !data?.google_tokens_encrypted) return null;
    return decryptJson<StoredGoogleTokens>(String(data.google_tokens_encrypted));
  },

  async getAiSyncJob(email: string): Promise<AiSyncJobRecord | null> {
    const db = getSupabaseAdmin();
    if (!db || !email) return null;

    const { data, error } = await db
      .from("ai_sync_jobs")
      .select("*")
      .eq("user_email", normalizeEmail(email))
      .maybeSingle();

    if (error || !data) return null;
    return {
      userEmail: String(data.user_email),
      runId: data.run_id ? String(data.run_id) : null,
      status: (data.status || "idle") as AiSyncJobStatus,
      stage: String(data.stage || "idle"),
      percent: Number(data.percent || 0),
      message: String(data.message || ""),
      totalFiles: Number(data.total_files || 0),
      syncedFiles: Number(data.synced_files || 0),
      totalMedia: Number(data.total_media || 0),
      analyzedMedia: Number(data.analyzed_media || 0),
      error: data.error ? String(data.error) : null,
      startedAt: String(data.started_at || new Date().toISOString()),
      updatedAt: String(data.updated_at || new Date().toISOString()),
    };
  },

  async upsertAiSyncJob(
    email: string,
    patch: Partial<{
      runId: string | null;
      status: AiSyncJobStatus;
      stage: string;
      percent: number;
      message: string;
      totalFiles: number;
      syncedFiles: number;
      totalMedia: number;
      analyzedMedia: number;
      error: string | null;
      startedAt: string;
    }>
  ): Promise<boolean> {
    const db = getSupabaseAdmin();
    if (!db || !email) return false;

    const row: Record<string, unknown> = {
      user_email: normalizeEmail(email),
      updated_at: new Date().toISOString(),
    };
    if (patch.runId !== undefined) row.run_id = patch.runId;
    if (patch.status !== undefined) row.status = patch.status;
    if (patch.stage !== undefined) row.stage = patch.stage;
    if (patch.percent !== undefined) {
      row.percent = Math.max(0, Math.min(100, Math.round(patch.percent)));
    }
    if (patch.message !== undefined) row.message = patch.message;
    if (patch.totalFiles !== undefined) row.total_files = patch.totalFiles;
    if (patch.syncedFiles !== undefined) row.synced_files = patch.syncedFiles;
    if (patch.totalMedia !== undefined) row.total_media = patch.totalMedia;
    if (patch.analyzedMedia !== undefined) row.analyzed_media = patch.analyzedMedia;
    if (patch.error !== undefined) row.error = patch.error;
    if (patch.startedAt !== undefined) row.started_at = patch.startedAt;

    const { error } = await db
      .from("ai_sync_jobs")
      .upsert(row, { onConflict: "user_email" });
    if (error) {
      console.error("Supabase upsertAiSyncJob error:", error);
      return false;
    }
    return true;
  },

  // ───────────────────────────────────────────────────────────────────────────
  // Shared Master Workspace Config (single Google Drive + shared AI settings)
  // ───────────────────────────────────────────────────────────────────────────

  async getWorkspaceConfig(): Promise<WorkspaceConfigRecord | null> {
    const db = getSupabaseAdmin();
    if (!db) return null;

    const { data, error } = await db
      .from("workspace_config")
      .select("owner_email, google_tokens_encrypted, ai_config_encrypted, updated_at")
      .eq("id", "default")
      .maybeSingle();

    if (error || !data) return null;
    return {
      ownerEmail: String(data.owner_email || ""),
      googleTokens: data.google_tokens_encrypted
        ? decryptJson<StoredGoogleTokens>(String(data.google_tokens_encrypted))
        : null,
      aiConfig: data.ai_config_encrypted
        ? decryptJson<StoredAiConfig>(String(data.ai_config_encrypted))
        : null,
      updatedAt: String(data.updated_at || new Date().toISOString()),
    };
  },

  async saveWorkspaceDriveTokens(
    ownerEmail: string,
    tokens: StoredGoogleTokens
  ): Promise<boolean> {
    const db = getSupabaseAdmin();
    if (!db || !ownerEmail || !tokens.accessToken) return false;

    const normalized = normalizeEmail(ownerEmail);
    let merged: StoredGoogleTokens = { ...tokens };
    if (!merged.refreshToken) {
      const existing = await this.getWorkspaceConfig();
      if (
        existing?.ownerEmail === normalized &&
        existing.googleTokens?.refreshToken
      ) {
        merged = { ...merged, refreshToken: existing.googleTokens.refreshToken };
      }
    }

    const encrypted = encryptJson(merged);
    const { error } = await db.from("workspace_config").upsert(
      {
        id: "default",
        owner_email: normalized,
        google_tokens_encrypted: encrypted,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "id" }
    );
    if (error) {
      console.error("Supabase saveWorkspaceDriveTokens error:", error);
      return false;
    }
    return true;
  },

  async saveWorkspaceAiConfig(
    aiConfig: StoredAiConfig,
    ownerEmail?: string
  ): Promise<boolean> {
    const db = getSupabaseAdmin();
    if (!db) return false;

    const existing = await this.getWorkspaceConfig();
    const resolvedOwner =
      (ownerEmail && normalizeEmail(ownerEmail)) ||
      existing?.ownerEmail ||
      "";

    const { error } = await db.from("workspace_config").upsert(
      {
        id: "default",
        owner_email: resolvedOwner,
        ai_provider: aiConfig.provider,
        ai_config_encrypted: encryptJson(aiConfig),
        updated_at: new Date().toISOString(),
      },
      { onConflict: "id" }
    );
    if (error) {
      console.error("Supabase saveWorkspaceAiConfig error:", error);
      return false;
    }
    return true;
  },

  // ───────────────────────────────────────────────────────────────────────────
  // Multi-user Accounts (public.app_users)
  // ───────────────────────────────────────────────────────────────────────────

  async getUserById(id: string): Promise<AppUserRecord | null> {
    const db = getSupabaseAdmin();
    if (!db || !id) return null;
    const { data, error } = await db
      .from("app_users")
      .select("*")
      .eq("id", id)
      .maybeSingle();
    if (error || !data) return null;
    return mapAppUserRow(data as Record<string, unknown>);
  },

  async getUserByUsernameOrEmail(
    identifier: string
  ): Promise<AppUserRecord | null> {
    const db = getSupabaseAdmin();
    const clean = identifier.trim().toLowerCase();
    if (!db || !clean) return null;

    const col = clean.includes("@") ? "email" : "username";
    const { data, error } = await db
      .from("app_users")
      .select("*")
      .eq(col, clean)
      .maybeSingle();
    if (error || !data) return null;
    return mapAppUserRow(data as Record<string, unknown>);
  },

  async getUserByGoogleSub(googleSub: string): Promise<AppUserRecord | null> {
    const db = getSupabaseAdmin();
    if (!db || !googleSub) return null;
    const { data, error } = await db
      .from("app_users")
      .select("*")
      .eq("google_sub", googleSub)
      .maybeSingle();
    if (error || !data) return null;
    return mapAppUserRow(data as Record<string, unknown>);
  },

  async createPasswordUser(params: {
    username: string;
    passwordHash: string;
    displayName: string;
    email?: string | null;
    role?: UserRole;
  }): Promise<{ user: AppUserRecord | null; error?: string }> {
    const db = getSupabaseAdmin();
    if (!db) return { user: null, error: "Supabase chưa được cấu hình." };

    const username = params.username.trim().toLowerCase();
    const email = params.email?.trim().toLowerCase() || null;

    const { data, error } = await db
      .from("app_users")
      .insert({
        username,
        email,
        password_hash: params.passwordHash,
        display_name: params.displayName.trim() || username,
        role: params.role || "member",
        is_active: true,
      })
      .select("*")
      .single();

    if (error || !data) {
      if (error?.code === "23505") {
        return {
          user: null,
          error: "Tên đăng nhập hoặc email đã được sử dụng.",
        };
      }
      console.error("Supabase createPasswordUser error:", error);
      return { user: null, error: "Không thể tạo tài khoản." };
    }
    return { user: mapAppUserRow(data as Record<string, unknown>) };
  },

  async upsertGoogleUser(params: {
    googleSub: string;
    email: string;
    displayName: string;
    avatarUrl?: string;
    forceAdmin?: boolean;
  }): Promise<AppUserRecord | null> {
    const db = getSupabaseAdmin();
    if (!db || !params.email) return null;

    const normalizedEmail = normalizeEmail(params.email);

    // 1. Check by google_sub first, then by email (handles pre-seeded admin user)
    let existing = await this.getUserByGoogleSub(params.googleSub);
    if (!existing) {
      existing = await this.getUserByUsernameOrEmail(normalizedEmail);
    }

    if (existing) {
      const nextRole: UserRole =
        params.forceAdmin || existing.role === "admin" ? "admin" : "member";
      const { data, error } = await db
        .from("app_users")
        .update({
          google_sub: params.googleSub,
          email: normalizedEmail,
          display_name: params.displayName || existing.displayName,
          avatar_url: params.avatarUrl || existing.avatarUrl,
          role: nextRole,
          updated_at: new Date().toISOString(),
        })
        .eq("id", existing.id)
        .select("*")
        .single();
      if (error || !data) return existing;
      return mapAppUserRow(data as Record<string, unknown>);
    }

    const { data, error } = await db
      .from("app_users")
      .insert({
        google_sub: params.googleSub,
        email: normalizedEmail,
        display_name: params.displayName || normalizedEmail.split("@")[0],
        avatar_url: params.avatarUrl || null,
        role: params.forceAdmin ? "admin" : "member",
        is_active: true,
      })
      .select("*")
      .single();

    if (error || !data) {
      console.error("Supabase upsertGoogleUser error:", error);
      return null;
    }
    return mapAppUserRow(data as Record<string, unknown>);
  },

  async updateUserPreferences(
    userId: string,
    patch: { safeMode?: boolean; layoutMode?: "grid" | "list" }
  ): Promise<boolean> {
    const db = getSupabaseAdmin();
    if (!db || !userId) return false;

    const update: Record<string, unknown> = {
      updated_at: new Date().toISOString(),
    };
    if (typeof patch.safeMode === "boolean") update.safe_mode = patch.safeMode;
    if (patch.layoutMode === "grid" || patch.layoutMode === "list") {
      update.layout_mode = patch.layoutMode;
    }

    const { error } = await db
      .from("app_users")
      .update(update)
      .eq("id", userId);
    return !error;
  },

  async listUsers(): Promise<AppUserRecord[]> {
    const db = getSupabaseAdmin();
    if (!db) return [];
    const { data, error } = await db
      .from("app_users")
      .select("*")
      .order("created_at", { ascending: false })
      .limit(200);
    if (error || !data) return [];
    return data.map((row) => mapAppUserRow(row as Record<string, unknown>));
  },

  async adminUpdateUser(
    userId: string,
    patch: { role?: UserRole; isActive?: boolean }
  ): Promise<AppUserRecord | null> {
    const db = getSupabaseAdmin();
    if (!db || !userId) return null;

    const update: Record<string, unknown> = {
      updated_at: new Date().toISOString(),
    };
    if (patch.role === "admin" || patch.role === "member") {
      update.role = patch.role;
    }
    if (typeof patch.isActive === "boolean") {
      update.is_active = patch.isActive;
    }

    const { data, error } = await db
      .from("app_users")
      .update(update)
      .eq("id", userId)
      .select("*")
      .single();
    if (error || !data) return null;
    return mapAppUserRow(data as Record<string, unknown>);
  },
};
