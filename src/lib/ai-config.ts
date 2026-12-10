import { cookies } from "next/headers";
import { SignJWT, jwtVerify } from "jose";
import { supabaseStore } from "@/lib/supabase-store";
import type { AiConfigPublic, AiProviderId } from "@/types/drive";

const AI_CONFIG_COOKIE = "gdrive_ai_config";

export interface StoredAiConfig {
  provider: AiProviderId;
  geminiApiKey?: string;
  geminiModel?: string;
  openAiApiKey?: string;
  openAiBaseUrl?: string;
  openAiModel?: string;
  voyageApiKey?: string;
  voyageEmbedModel?: string;
  voyageRerankModel?: string;
  useVoyageRerank?: boolean;
  ollamaBaseUrl?: string;
  ollamaModel?: string;
  ollamaEmbedModel?: string;
}

export interface ResolvedAiConfig {
  provider: AiProviderId;
  geminiApiKey: string;
  geminiModel: string;
  openAiApiKey: string;
  openAiBaseUrl: string;
  openAiModel: string;
  voyageApiKey: string;
  voyageEmbedModel: string;
  voyageRerankModel: string;
  useVoyageRerank: boolean;
  ollamaBaseUrl: string;
  ollamaModel: string;
  ollamaEmbedModel: string;
}

function getSecretKey(): Uint8Array {
  const secret =
    process.env.SESSION_SECRET ||
    "gg-drive-manager-local-dev-secret-change-in-production-32bytes";
  return new TextEncoder().encode(secret);
}

async function getStoredAiConfigCookie(): Promise<StoredAiConfig | null> {
  try {
    const cookieStore = await cookies();
    const raw = cookieStore.get(AI_CONFIG_COOKIE)?.value;
    if (!raw) return null;
    const { payload } = await jwtVerify(raw, getSecretKey());
    return payload as unknown as StoredAiConfig;
  } catch {
    return null;
  }
}

export async function saveAiConfigCookie(
  patch: Partial<StoredAiConfig>,
  userEmail?: string,
  options?: { saveAsWorkspaceDefault?: boolean }
) {
  const dbSettings =
    userEmail && supabaseStore.isConfigured()
      ? await supabaseStore.getAccountSettings(userEmail)
      : null;
  const current = dbSettings?.aiConfig ?? (await getStoredAiConfigCookie());

  const merged: StoredAiConfig = {
    provider: patch.provider ?? current?.provider ?? "none",
    geminiApiKey:
      patch.geminiApiKey !== undefined
        ? patch.geminiApiKey
        : current?.geminiApiKey,
    geminiModel:
      patch.geminiModel !== undefined
        ? patch.geminiModel
        : current?.geminiModel,
    openAiApiKey:
      patch.openAiApiKey !== undefined
        ? patch.openAiApiKey
        : current?.openAiApiKey,
    openAiBaseUrl:
      patch.openAiBaseUrl !== undefined
        ? patch.openAiBaseUrl
        : current?.openAiBaseUrl,
    openAiModel:
      patch.openAiModel !== undefined
        ? patch.openAiModel
        : current?.openAiModel,
    voyageApiKey:
      patch.voyageApiKey !== undefined
        ? patch.voyageApiKey
        : current?.voyageApiKey,
    voyageEmbedModel:
      patch.voyageEmbedModel !== undefined
        ? patch.voyageEmbedModel
        : current?.voyageEmbedModel,
    voyageRerankModel:
      patch.voyageRerankModel !== undefined
        ? patch.voyageRerankModel
        : current?.voyageRerankModel,
    useVoyageRerank:
      patch.useVoyageRerank !== undefined
        ? patch.useVoyageRerank
        : current?.useVoyageRerank,
    ollamaBaseUrl:
      patch.ollamaBaseUrl !== undefined
        ? patch.ollamaBaseUrl
        : current?.ollamaBaseUrl,
    ollamaModel:
      patch.ollamaModel !== undefined
        ? patch.ollamaModel
        : current?.ollamaModel,
    ollamaEmbedModel:
      patch.ollamaEmbedModel !== undefined
        ? patch.ollamaEmbedModel
        : current?.ollamaEmbedModel,
  };

  // Persist per-user encrypted AI config in account_settings; only Admin updates shared system default
  if (supabaseStore.isConfigured()) {
    if (userEmail) {
      await supabaseStore.upsertAccountSettings(userEmail, { aiConfig: merged });
    }
    if (options?.saveAsWorkspaceDefault) {
      await supabaseStore.saveWorkspaceAiConfig(merged, userEmail);
    }
  }

  const token = await new SignJWT(merged as unknown as Record<string, unknown>)
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime("90d")
    .sign(getSecretKey());

  const cookieStore = await cookies();
  cookieStore.set(AI_CONFIG_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 60 * 60 * 24 * 90,
  });
}

function mergeStoredAiConfig(
  base: StoredAiConfig | null | undefined,
  override: StoredAiConfig | null | undefined
): StoredAiConfig | null {
  if (!base && !override) return null;
  if (!base) return override ?? null;
  if (!override) return base;

  const pickStr = (ov?: string, bs?: string) =>
    ov !== undefined && ov.trim() !== "" ? ov : bs;

  return {
    provider:
      override.provider && override.provider !== "none"
        ? override.provider
        : base.provider,
    geminiApiKey: pickStr(override.geminiApiKey, base.geminiApiKey),
    geminiModel: pickStr(override.geminiModel, base.geminiModel),
    openAiApiKey: pickStr(override.openAiApiKey, base.openAiApiKey),
    openAiBaseUrl: pickStr(override.openAiBaseUrl, base.openAiBaseUrl),
    openAiModel: pickStr(override.openAiModel, base.openAiModel),
    voyageApiKey: pickStr(override.voyageApiKey, base.voyageApiKey),
    voyageEmbedModel: pickStr(override.voyageEmbedModel, base.voyageEmbedModel),
    voyageRerankModel: pickStr(override.voyageRerankModel, base.voyageRerankModel),
    useVoyageRerank:
      override.useVoyageRerank !== undefined
        ? override.useVoyageRerank
        : base.useVoyageRerank,
    ollamaBaseUrl: pickStr(override.ollamaBaseUrl, base.ollamaBaseUrl),
    ollamaModel: pickStr(override.ollamaModel, base.ollamaModel),
    ollamaEmbedModel: pickStr(override.ollamaEmbedModel, base.ollamaEmbedModel),
  };
}

export async function getResolvedAiConfig(
  userEmail?: string
): Promise<ResolvedAiConfig> {
  const [wsConfig, dbSettings] = supabaseStore.isConfigured()
    ? await Promise.all([
        supabaseStore.getWorkspaceConfig(),
        userEmail ? supabaseStore.getAccountSettings(userEmail) : Promise.resolve(null),
      ])
    : [null, null];

  // Shared system default (workspace_config) overridden by per-user config (account_settings)
  const mergedDb = mergeStoredAiConfig(wsConfig?.aiConfig, dbSettings?.aiConfig);
  const stored = mergedDb ?? (await getStoredAiConfigCookie());

  const geminiApiKey = (
    stored?.geminiApiKey ||
    process.env.GEMINI_API_KEY ||
    ""
  ).trim();
  const openAiApiKey = (
    stored?.openAiApiKey ||
    process.env.OPENAI_API_KEY ||
    ""
  ).trim();
  const openAiBaseUrl = (
    stored?.openAiBaseUrl ||
    process.env.OPENAI_BASE_URL ||
    "https://api.openai.com/v1"
  )
    .trim()
    .replace(/\/$/, "");
  const voyageApiKey = (
    stored?.voyageApiKey ||
    process.env.VOYAGE_API_KEY ||
    ""
  ).trim();
  const voyageEmbedModel = (
    stored?.voyageEmbedModel ||
    process.env.VOYAGE_EMBED_MODEL ||
    "voyage-multimodal-3.5"
  ).trim();
  const rawVoyageRerankModel = (
    stored?.voyageRerankModel ||
    process.env.VOYAGE_RERANK_MODEL ||
    "rerank-3"
  ).trim();
  const voyageRerankModel = /^rerank-2\.5/i.test(rawVoyageRerankModel)
    ? "rerank-3"
    : rawVoyageRerankModel || "rerank-3";
  const useVoyageRerank =
    stored?.useVoyageRerank !== undefined ? Boolean(stored.useVoyageRerank) : true;
  const ollamaBaseUrl = (
    stored?.ollamaBaseUrl ||
    process.env.OLLAMA_BASE_URL ||
    "http://localhost:11434"
  )
    .trim()
    .replace(/\/$/, "");
  const ollamaModel = (
    stored?.ollamaModel ||
    process.env.OLLAMA_MODEL ||
    "qwen2.5:7b"
  ).trim();
  const ollamaEmbedModel = (
    stored?.ollamaEmbedModel ||
    process.env.OLLAMA_EMBED_MODEL ||
    "nomic-embed-text"
  ).trim();
  const geminiModel = (stored?.geminiModel || "gemini-3.5-flash-lite").trim();
  const openAiModel = (stored?.openAiModel || "gpt-4o-mini").trim();

  let provider: AiProviderId = stored?.provider || "none";
  if (provider === "none") {
    if (geminiApiKey) provider = "gemini";
    else if (openAiApiKey) provider = "openai";
    else if (process.env.OLLAMA_MODEL || process.env.OLLAMA_BASE_URL)
      provider = "ollama";
  }

  return {
    provider,
    geminiApiKey,
    geminiModel,
    openAiApiKey,
    openAiBaseUrl,
    openAiModel,
    voyageApiKey,
    voyageEmbedModel,
    voyageRerankModel,
    useVoyageRerank,
    ollamaBaseUrl,
    ollamaModel,
    ollamaEmbedModel,
  };
}

export async function getPublicAiConfig(
  userEmail?: string
): Promise<AiConfigPublic> {
  const cfg = await getResolvedAiConfig(userEmail);
  const configured =
    (cfg.provider === "gemini" && Boolean(cfg.geminiApiKey)) ||
    (cfg.provider === "openai" && Boolean(cfg.openAiApiKey)) ||
    (cfg.provider === "ollama" && Boolean(cfg.ollamaBaseUrl && cfg.ollamaModel));

  const activeModel =
    cfg.provider === "gemini"
      ? cfg.geminiModel
      : cfg.provider === "openai"
        ? cfg.openAiModel
        : cfg.provider === "ollama"
          ? cfg.ollamaModel
          : "";

  return {
    provider: cfg.provider,
    configured,
    hasGeminiKey: Boolean(cfg.geminiApiKey),
    hasOpenAiKey: Boolean(cfg.openAiApiKey),
    hasVoyageKey: Boolean(cfg.voyageApiKey),
    geminiModel: cfg.geminiModel,
    openAiBaseUrl: cfg.openAiBaseUrl,
    openAiModel: cfg.openAiModel,
    voyageEmbedModel: cfg.voyageEmbedModel,
    voyageRerankModel: cfg.voyageRerankModel,
    useVoyageRerank: cfg.useVoyageRerank,
    ollamaBaseUrl: cfg.ollamaBaseUrl,
    ollamaModel: cfg.ollamaModel,
    ollamaEmbedModel: cfg.ollamaEmbedModel,
    activeModel,
  };
}
