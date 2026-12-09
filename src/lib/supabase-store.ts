import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { decryptJson, encryptJson } from "@/lib/crypto";
import type { StoredAiConfig } from "@/lib/ai-config";
import type { AiProviderId, AiSearchResponse } from "@/types/drive";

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
    embedModel: string
  ): Promise<Map<string, string>> {
    const map = new Map<string, string>();
    const db = getSupabaseAdmin();
    if (!db || !email) return map;

    const { data, error } = await db
      .from("drive_file_embeddings")
      .select("file_id, modified_time")
      .eq("user_email", normalizeEmail(email))
      .eq("embed_model", embedModel)
      .not("embedding", "is", null);

    if (error || !data) return map;
    for (const row of data) {
      map.set(String(row.file_id), String(row.modified_time));
    }
    return map;
  },

  async getExistingExcerptsMap(email: string): Promise<Map<string, string>> {
    const map = new Map<string, string>();
    const db = getSupabaseAdmin();
    if (!db || !email) return map;

    const { data, error } = await db
      .from("drive_file_embeddings")
      .select("file_id, content_excerpt, updated_at")
      .eq("user_email", normalizeEmail(email))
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
        name: r.name,
        mime_type: r.mimeType,
        size: r.size,
        starred: r.starred,
        trashed: r.trashed,
        ...(r.contentExcerpt !== undefined
          ? { content_excerpt: r.contentExcerpt }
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

  async matchDriveFilesByVector(
    email: string,
    embedModel: string,
    queryEmbedding: number[],
    includeTrash = false,
    matchCount = 120
  ): Promise<
    Array<{ fileId: string; similarity: number; contentExcerpt: string | null }>
  > {
    const db = getSupabaseAdmin();
    if (!db || !email || queryEmbedding.length !== 1024) return [];

    const { data, error } = await db.rpc("match_drive_files", {
      p_user_email: normalizeEmail(email),
      p_embed_model: embedModel,
      p_query_embedding: `[${queryEmbedding.join(",")}]`,
      p_include_trash: includeTrash,
      p_match_count: matchCount,
    });

    if (error || !Array.isArray(data)) {
      if (error) console.error("Supabase match_drive_files RPC error:", error);
      return [];
    }

    return data.map(
      (row: {
        file_id: string;
        similarity: number;
        content_excerpt?: string | null;
      }) => ({
        fileId: String(row.file_id),
        similarity: Math.max(0, Number(row.similarity) || 0),
        contentExcerpt: row.content_excerpt ? String(row.content_excerpt) : null,
      })
    );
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

  async saveGoogleTokens(
    email: string,
    tokens: StoredGoogleTokens
  ): Promise<boolean> {
    const db = getSupabaseAdmin();
    if (!db || !email || !tokens.accessToken) return false;

    const normalized = normalizeEmail(email);
    // Preserve an existing refreshToken if the new payload doesn't include one
    let merged: StoredGoogleTokens = { ...tokens };
    if (!merged.refreshToken) {
      const existing = await this.getGoogleTokens(normalized);
      if (existing?.refreshToken) {
        merged = { ...merged, refreshToken: existing.refreshToken };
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
};
