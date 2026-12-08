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
};
