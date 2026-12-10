import { getResolvedAiConfig, type ResolvedAiConfig } from "@/lib/ai-config";
import { supabaseStore } from "@/lib/supabase-store";
import type {
  AiSearchMatch,
  AiSearchResponse,
  DriveItem,
} from "@/types/drive";

const EMBED_DIMENSIONS = 1024;
const RRF_K = 60;
const RRF_RERANK_TOP_N = 40;
/**
 * Minimum Voyage cross-encoder relevance_score to keep a reranked result.
 * Calibrated on `src/lib/__tests__/fixtures/search-eval.json` (40 Vietnamese queries)
 * and live Voyage rerank-3 / rerank-3-lite benchmarks (~0.27-0.30 noise ceiling vs 0.60+ true matches).
 */
export const RERANK_MIN_RELEVANCE_SCORE = 0.3;

/**
 * Reciprocal Rank Fusion (RRF): scale-invariant rank aggregation across multiple retrieval lists
 * (e.g., dense vector search + lexical/trigram search).
 */
export function rrfFuse(
  lists: string[][],
  k = RRF_K
): Array<{ id: string; score: number }> {
  const scores = new Map<string, number>();
  for (const list of lists) {
    for (let rank = 0; rank < list.length; rank++) {
      const id = list[rank];
      if (!id) continue;
      scores.set(id, (scores.get(id) ?? 0) + 1 / (k + rank + 1));
    }
  }
  return Array.from(scores.entries())
    .map(([id, score]) => ({ id, score }))
    .sort((a, b) => b.score - a.score);
}

export function getEmbedModelKey(cfg: ResolvedAiConfig): string {
  if (cfg.voyageApiKey) return `voyage:${cfg.voyageEmbedModel}:${EMBED_DIMENSIONS}:v2`;
  if (cfg.provider === "gemini") return `gemini-embedding-001:${EMBED_DIMENSIONS}:v2`;
  if (cfg.provider === "openai") return `text-embedding-3-small:${EMBED_DIMENSIONS}:v2`;
  return `ollama:${cfg.ollamaEmbedModel}:v2`;
}

function splitIdentifierTokens(input: string): string {
  return input
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .replace(/[-_./\\]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function getVietnameseFileTypeLabel(item: DriveItem): string {
  if (item.isFolder) return "Thư mục";
  const m = item.mimeType.toLowerCase();
  const n = item.name.toLowerCase();
  if (m === "image/gif" || n.endsWith(".gif")) return "Ảnh động GIF";
  if (m.startsWith("image/")) return "Hình ảnh";
  if (m.startsWith("video/")) return "Video";
  if (m === "application/pdf" || n.endsWith(".pdf")) return "Tài liệu PDF";
  if (m.includes("spreadsheet") || m.includes("excel") || /\.(xlsx|xls|csv)$/.test(n)) {
    return "Bảng tính Excel";
  }
  if (m.includes("presentation") || /\.(pptx|ppt)$/.test(n)) {
    return "Bài trình chiếu PowerPoint";
  }
  if (/\.(zip|rar|7z|tar|gz)$/.test(n) || m.includes("zip") || m.includes("rar")) {
    return "Tệp nén lưu trữ";
  }
  if (m.startsWith("text/") || m.includes("document") || /\.(docx?|md|txt|sql|js|ts|json)$/.test(n)) {
    return "Tài liệu văn bản";
  }
  return item.mimeType;
}

function formatParentPathForSearch(item: DriveItem): string {
  if (!item.parents || item.parents.length === 0) return "";
  const readable = item.parents
    .filter((p) => p && p !== "root" && (p.includes("/") || p.length < 24))
    .map((p) => splitIdentifierTokens(p))
    .filter(Boolean);
  return readable.join(" ");
}

function normalizeSearchText(input: string): string {
  return splitIdentifierTokens(input)
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// Keep media/file-type words ("video", "anh", "hinh", "pdf", "mp4", "image", "photo")
// OUT of lexical stop words so filenames containing them retain lexical ranking signal.
const LEXICAL_STOP_WORDS = new Set([
  "tim", "kiem", "file", "files", "tep", "tap", "tin", "cac", "nhung", "cua",
  "toi", "cho", "ve", "co", "trong", "nay", "va", "hoac", "hay", "giup", "xem",
  "tat", "ca", "lien", "quan", "den", "la", "gi", "khong", "moi", "nhat",
  "gan", "day", "lon", "nang", "nho", "nhe", "folder", "thu", "muc", "find",
  "search", "show", "me", "my", "all", "the", "with", "about", "for", "and",
]);

function computeLexicalScore(
  query: string,
  item: DriveItem,
  cachedExcerpt?: string
): number {
  const normQuery = normalizeSearchText(query);
  if (!normQuery) return 0;

  const tokens = normQuery
    .split(" ")
    .filter((w) => w.length >= 2 && !LEXICAL_STOP_WORDS.has(w));
  if (tokens.length === 0) return 0;

  const normName = normalizeSearchText(item.name);
  const normPath = normalizeSearchText(formatParentPathForSearch(item));
  const normBody = normalizeSearchText(
    `${getVietnameseFileTypeLabel(item)} ${normPath} ${item.modifiedTime ? item.modifiedTime.slice(0, 10) : ""} ${item.description || ""} ${(item.tags || []).join(" ")} ${cachedExcerpt || ""} ${
      item.previewContent && !item.previewContent.startsWith("data:")
        ? item.previewContent.slice(0, 20000)
        : ""
    }`
  );

  let matched = 0;
  let score = 0;
  for (const token of tokens) {
    const wordRe = new RegExp(`(?:^|\\s)${token}(?:$|\\s)`);
    if (wordRe.test(normName)) {
      matched++;
      score += 1.0;
    } else if (normName.includes(token)) {
      matched++;
      score += 0.75;
    } else if (wordRe.test(normBody)) {
      matched++;
      score += 0.85;
    } else if (normBody.includes(token)) {
      matched++;
      score += 0.55;
    }
  }

  if (matched === 0) return 0;
  return Math.min(1, score / tokens.length);
}

export class AiNotConfiguredError extends Error {
  code = "AI_NOT_CONFIGURED";
  constructor(message: string) {
    super(message);
  }
}

export interface AiConversationTurnInput {
  query: string;
  answer?: string;
  fileIds?: string[];
  fileNames?: string[];
}

export interface LoadedMediaForAi {
  mimeType: string;
  base64: string;
  kind?: "image" | "gif-storyboard" | "video" | "video-thumbnail" | "pdf";
}

export interface RunAiSearchOptions {
  userEmail?: string;
  history?: AiConversationTurnInput[];
  contextFileIds?: string[];
  contentLoader?: (item: DriveItem) => Promise<string | null>;
  imageLoader?: (
    item: DriveItem
  ) => Promise<{ mimeType: string; base64: string } | null>;
  mediaLoader?: (item: DriveItem) => Promise<LoadedMediaForAi | null>;
}

declare global {
  var __driveEmbeddingCache: Map<string, number[]> | undefined;
}

function getEmbeddingCache(): Map<string, number[]> {
  if (!globalThis.__driveEmbeddingCache) {
    globalThis.__driveEmbeddingCache = new Map();
  }
  return globalThis.__driveEmbeddingCache;
}

function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

export function buildFileDocumentText(item: DriveItem): string {
  const cleanName = splitIdentifierTokens(item.name);
  const nameLine =
    cleanName && cleanName !== item.name
      ? `${item.name} (${cleanName})`
      : item.name;
  const parentPath = formatParentPathForSearch(item);
  const typeLabel = getVietnameseFileTypeLabel(item);
  const dateLabel = item.modifiedTime
    ? `Ngày sửa: ${item.modifiedTime.slice(0, 10)}`
    : "";
  const parts = [
    nameLine,
    parentPath ? `Thư mục: ${parentPath}` : "",
    `Loại: ${typeLabel}`,
    dateLabel,
    item.description || "",
    item.tags?.length ? item.tags.join(" ") : "",
    item.previewContent && !item.previewContent.startsWith("data:")
      ? item.previewContent.slice(0, 1500)
      : "",
  ];
  return parts.filter(Boolean).join("\n");
}

const DEFAULT_CHUNK_TARGET_TOKENS = 400;
const DEFAULT_CHUNK_MIN_TOKENS = 300;
const DEFAULT_CHUNK_MAX_TOKENS = 500;
const DEFAULT_CHUNK_OVERLAP_TOKENS = 50;
const DEFAULT_MAX_CHUNKS_PER_FILE = 20;

/**
 * Estimates token count for Vietnamese + English text (~1.25 tokens per whitespace word).
 */
export function estimateTokenCount(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  const words = trimmed.split(/\s+/).filter(Boolean);
  return Math.ceil(words.length * 1.25);
}

/**
 * Splits long text into overlapping 300–500 token chunks along paragraph/word boundaries.
 * Returns a single-element array when the text already fits within `maxTokens`.
 */
export function chunkDocumentText(
  text: string,
  options: {
    targetTokens?: number;
    minTokens?: number;
    maxTokens?: number;
    overlapTokens?: number;
    maxChunks?: number;
  } = {}
): string[] {
  const cleaned = text.replace(/\r\n/g, "\n").trim();
  if (!cleaned) return [];

  const targetTokens = options.targetTokens ?? DEFAULT_CHUNK_TARGET_TOKENS;
  const minTokens = options.minTokens ?? DEFAULT_CHUNK_MIN_TOKENS;
  const maxTokens = options.maxTokens ?? DEFAULT_CHUNK_MAX_TOKENS;
  const overlapTokens = options.overlapTokens ?? DEFAULT_CHUNK_OVERLAP_TOKENS;
  const maxChunks = options.maxChunks ?? DEFAULT_MAX_CHUNKS_PER_FILE;

  if (estimateTokenCount(cleaned) <= maxTokens) {
    return [cleaned];
  }

  const targetWords = Math.max(120, Math.floor(targetTokens / 1.25));
  const minWords = Math.max(80, Math.floor(minTokens / 1.25));
  const maxWords = Math.max(targetWords, Math.floor(maxTokens / 1.25));
  const overlapWords = Math.max(0, Math.floor(overlapTokens / 1.25));

  const words = cleaned.split(/\s+/).filter(Boolean);
  const chunks: string[] = [];
  let start = 0;

  while (start < words.length && chunks.length < maxChunks) {
    let end = Math.min(words.length, start + targetWords);

    // If remaining tail is small, pull it into this chunk up to maxWords
    if (words.length - end > 0 && words.length - end < Math.floor(minWords * 0.45)) {
      if (words.length - start <= maxWords) {
        end = words.length;
      }
    } else if (end < words.length) {
      // Try to end cleanly at sentence punctuation within [minWords, maxWords]
      const searchUpper = Math.min(words.length, start + maxWords);
      let bestBoundary = -1;
      for (let i = end; i < searchUpper; i++) {
        if (/[.!?。]$/.test(words[i])) {
          bestBoundary = i + 1;
          break;
        }
      }
      if (bestBoundary === -1) {
        const searchLower = Math.max(start + minWords, end - 40);
        for (let i = end - 1; i >= searchLower; i--) {
          if (/[.!?。]$/.test(words[i])) {
            bestBoundary = i + 1;
            break;
          }
        }
      }
      if (bestBoundary !== -1) {
        end = bestBoundary;
      }
    }

    chunks.push(words.slice(start, end).join(" "));
    if (end >= words.length) break;

    const nextStart = Math.max(start + 1, end - overlapWords);
    start = nextStart;
  }

  return chunks;
}

/**
 * Builds contextualized 300–500 token chunks for a Drive file.
 * Short documents return a single metadata+body string; long documents return
 * multiple chunks prefixed with file metadata so every chunk preserves file identity.
 */
export function buildFileChunksForEmbedding(
  item: DriveItem,
  fullText?: string
): string[] {
  const body = (
    fullText ??
    (item.previewContent && !item.previewContent.startsWith("data:")
      ? item.previewContent
      : "")
  ).trim();

  if (!body || estimateTokenCount(body) <= DEFAULT_CHUNK_MAX_TOKENS) {
    const base = buildFileDocumentText(item);
    return fullText && !base.includes(body.slice(0, 80))
      ? [`${base}\n${body}`]
      : [base];
  }

  const cleanName = splitIdentifierTokens(item.name);
  const nameLine =
    cleanName && cleanName !== item.name
      ? `${item.name} (${cleanName})`
      : item.name;
  const parentPath = formatParentPathForSearch(item);
  const typeLabel = getVietnameseFileTypeLabel(item);
  const dateLabel = item.modifiedTime
    ? `Ngày sửa: ${item.modifiedTime.slice(0, 10)}`
    : "";
  const header = [
    nameLine,
    parentPath ? `Thư mục: ${parentPath}` : "",
    `Loại: ${typeLabel}`,
    dateLabel,
  ]
    .filter(Boolean)
    .join(" | ");

  const rawChunks = chunkDocumentText(body);
  return rawChunks.map(
    (chunk, idx) => `${header} [Đoạn ${idx + 1}/${rawChunks.length}]\n${chunk}`
  );
}

async function computeEmbeddingsDetailed(
  texts: string[],
  cfg: ResolvedAiConfig,
  taskType: "RETRIEVAL_QUERY" | "RETRIEVAL_DOCUMENT" = "RETRIEVAL_DOCUMENT"
): Promise<{
  vectors: number[][] | null;
  error?: string;
  rateLimited?: boolean;
}> {
  if (texts.length === 0) return { vectors: [] };

  // Chunk into safe batch sizes (Voyage max 128, Gemini batchEmbedContents max 100)
  const CHUNK_SIZE = cfg.voyageApiKey ? 96 : cfg.provider === "gemini" ? 80 : 100;
  const chunks: string[][] = [];
  for (let i = 0; i < texts.length; i += CHUNK_SIZE) {
    chunks.push(texts.slice(i, i + CHUNK_SIZE));
  }

  try {
    // Prefer Voyage AI Embeddings whenever VOYAGE_API_KEY is configured
    if (cfg.voyageApiKey) {
      const model = cfg.voyageEmbedModel || "voyage-multimodal-3.5";
      const isMultimodal = /multimodal/i.test(model);
      const endpoint = isMultimodal
        ? "https://api.voyageai.com/v1/multimodalembeddings"
        : "https://api.voyageai.com/v1/embeddings";
      const allVectors: number[][] = [];
      const inputType = taskType === "RETRIEVAL_QUERY" ? "query" : "document";
      for (const chunk of chunks) {
        const payload = isMultimodal
          ? {
              model,
              input_type: inputType,
              output_dimension: EMBED_DIMENSIONS,
              inputs: chunk.map((text) => ({
                content: [{ type: "text", text }],
              })),
            }
          : {
              model,
              input: chunk,
              input_type: inputType,
              output_dimension: EMBED_DIMENSIONS,
            };

        const res = await fetch(endpoint, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${cfg.voyageApiKey}`,
          },
          body: JSON.stringify(payload),
        });
        if (!res.ok) {
          const errData = (await res.json().catch(() => ({}))) as {
            detail?: string;
            error?: { message?: string };
          };
          return {
            vectors: null,
            rateLimited:
              res.status === 429 ||
              res.status === 502 ||
              res.status === 503 ||
              res.status === 504,
            error:
              errData?.detail ||
              errData?.error?.message ||
              `Voyage AI Embeddings lỗi (${res.status})`,
          };
        }
        const data = (await res.json()) as {
          data?: Array<{ index: number; embedding: number[] }>;
        };
        const sorted = (data.data || []).sort((a, b) => a.index - b.index);
        const vectors = sorted.map((d) => d.embedding);
        if (vectors.length !== chunk.length) {
          return { vectors: null, error: "Voyage AI trả về thiếu vector." };
        }
        allVectors.push(...vectors);
      }
      return { vectors: allVectors };
    }

    if (cfg.provider === "gemini") {
      const model = "gemini-embedding-001";
      const allVectors: number[][] = [];
      // Run chunks sequentially in small batches to avoid hitting Gemini free-tier RPM spikes
      for (const chunk of chunks) {
        const res = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${model}:batchEmbedContents?key=${encodeURIComponent(cfg.geminiApiKey)}`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              requests: chunk.map((text) => ({
                model: `models/${model}`,
                taskType,
                content: { parts: [{ text }] },
                outputDimensionality: EMBED_DIMENSIONS,
              })),
            }),
          }
        );
        if (!res.ok) {
          const errData = (await res.json().catch(() => ({}))) as {
            error?: { message?: string };
          };
          return {
            vectors: null,
            rateLimited: res.status === 429,
            error:
              errData?.error?.message ||
              `Gemini Embeddings lỗi (${res.status})`,
          };
        }
        const data = (await res.json()) as {
          embeddings?: Array<{ values?: number[] }>;
        };
        const vectors = (data.embeddings || []).map((e) => e.values || []);
        if (vectors.length !== chunk.length) {
          return { vectors: null, error: "Gemini trả về thiếu vector." };
        }
        allVectors.push(...vectors);
      }
      return { vectors: allVectors };
    }

    if (cfg.provider === "openai") {
      const openAiBase = (cfg.openAiBaseUrl || "https://api.openai.com/v1").replace(
        /\/$/,
        ""
      );
      const allVectors: number[][] = [];
      for (const chunk of chunks) {
        const res = await fetch(`${openAiBase}/embeddings`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${cfg.openAiApiKey}`,
          },
          body: JSON.stringify({
            model: "text-embedding-3-small",
            dimensions: EMBED_DIMENSIONS,
            input: chunk,
          }),
        });
        if (!res.ok) {
          const errData = (await res.json().catch(() => ({}))) as {
            error?: { message?: string };
          };
          return {
            vectors: null,
            rateLimited: res.status === 429,
            error:
              errData?.error?.message ||
              `OpenAI Embeddings lỗi (${res.status})`,
          };
        }
        const data = (await res.json()) as {
          data?: Array<{ index: number; embedding: number[] }>;
        };
        const sorted = (data.data || []).sort((a, b) => a.index - b.index);
        const vectors = sorted.map((d) => d.embedding);
        if (vectors.length !== chunk.length) {
          return { vectors: null, error: "OpenAI trả về thiếu vector." };
        }
        allVectors.push(...vectors);
      }
      return { vectors: allVectors };
    }

    if (cfg.provider === "ollama" && cfg.ollamaEmbedModel) {
      const allVectors: number[][] = [];
      for (const chunk of chunks) {
        const res = await fetch(`${cfg.ollamaBaseUrl}/api/embed`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            model: cfg.ollamaEmbedModel,
            input: chunk,
          }),
          signal: AbortSignal.timeout(20000),
        });
        if (!res.ok) {
          return { vectors: null, error: `Ollama Embed lỗi (${res.status})` };
        }
        const data = (await res.json()) as { embeddings?: number[][] };
        const vectors = data.embeddings || [];
        if (vectors.length !== chunk.length) {
          return { vectors: null, error: "Ollama trả về thiếu vector." };
        }
        allVectors.push(...vectors);
      }
      return { vectors: allVectors };
    }
  } catch (err) {
    return {
      vectors: null,
      error: err instanceof Error ? err.message : "Lỗi kết nối API Embedding.",
    };
  }

  return { vectors: null, error: "Chưa cấu hình Embedding provider." };
}

async function computeEmbeddings(
  texts: string[],
  cfg: ResolvedAiConfig,
  taskType: "RETRIEVAL_QUERY" | "RETRIEVAL_DOCUMENT" = "RETRIEVAL_DOCUMENT"
): Promise<number[][] | null> {
  const res = await computeEmbeddingsDetailed(texts, cfg, taskType);
  return res.vectors;
}

function fileTypeToMimePrefix(
  fileType?: "all" | "image" | "video" | "pdf" | "doc" | "spreadsheet" | "archive" | "folder"
): string | null {
  if (!fileType || fileType === "all") return null;
  if (fileType === "image") return "image/";
  if (fileType === "video") return "video/";
  if (fileType === "pdf") return "application/pdf";
  if (fileType === "folder") return "application/vnd.google-apps.folder";
  return null;
}

async function rankByVectorSimilarity(
  query: string,
  files: DriveItem[],
  cfg: ResolvedAiConfig,
  options: {
    userEmail?: string;
    includeTrash?: boolean;
    mimePrefix?: string | null;
    modifiedFrom?: string | null;
    modifiedTo?: string | null;
  } = {}
): Promise<{
  ranked: Array<{ file: DriveItem; similarity: number }>;
  usedEmbeddings: boolean;
  usedPgVector: boolean;
  degraded: boolean;
  cachedExcerpts: Map<string, string>;
}> {
  const embedModelKey = getEmbedModelKey(cfg);
  const cachedExcerpts = new Map<string, string>();
  let degraded = false;

  // Fast persistent path: Supabase pgvector (HNSW 1024-dim) + Incremental Sync
  if (options.userEmail && supabaseStore.isConfigured()) {
    const scopedFileIds = files.slice(0, 250).map((f) => f.id);
    const [indexedMap, existingExcerpts] = await Promise.all([
      supabaseStore.getIndexedFileTimestamps(
        options.userEmail,
        embedModelKey,
        scopedFileIds
      ),
      supabaseStore.getExistingExcerptsMap(options.userEmail, scopedFileIds),
    ]);

    // Always pre-populate cachedExcerpts with every known caption/excerpt for this user
    // so lexical matching & Voyage Rerank never miss previously inspected/captioned files
    for (const [fId, excerpt] of existingExcerpts.entries()) {
      cachedExcerpts.set(fId, excerpt);
    }

    const missingFiles: DriveItem[] = [];
    const missingTexts: string[] = [];
    // Keep inline incremental sync small (max 40 files = 1 API call) so it never triggers 429 or blocks search
    for (const file of files) {
      if (missingFiles.length >= 40) break;
      const existingMod = indexedMap.get(file.id);
      const isUpToDate =
        existingMod &&
        Math.abs(
          new Date(existingMod).getTime() - new Date(file.modifiedTime).getTime()
        ) < 2000;
      if (!isUpToDate) {
        missingFiles.push(file);
        const preservedExcerpt = existingExcerpts.get(file.id);
        const baseText = buildFileDocumentText(file);
        missingTexts.push(
          preservedExcerpt ? `${baseText}\n${preservedExcerpt}` : baseText
        );
      }
    }

    // Query embedding is critical; inline doc sync is best-effort and MUST NEVER block pgvector search
    const [queryVecs, docVecs] = await Promise.all([
      computeEmbeddings([query], cfg, "RETRIEVAL_QUERY"),
      missingTexts.length > 0
        ? computeEmbeddings(missingTexts, cfg, "RETRIEVAL_DOCUMENT")
        : Promise.resolve([] as number[][]),
    ]);

    if (
      missingFiles.length > 0 &&
      docVecs &&
      docVecs.length === missingFiles.length
    ) {
      await supabaseStore.upsertDriveEmbeddings(
        options.userEmail,
        embedModelKey,
        missingFiles.map((file, i) => ({
          fileId: file.id,
          modifiedTime: file.modifiedTime,
          name: file.name,
          mimeType: file.mimeType,
          size: file.size,
          starred: file.starred,
          trashed: file.trashed,
          contentExcerpt: existingExcerpts.get(file.id) ?? undefined,
          embedding: docVecs[i],
        }))
      );
    }

    if (
      queryVecs &&
      queryVecs.length === 1 &&
      queryVecs[0].length === EMBED_DIMENSIONS
    ) {
      const queryVector = queryVecs[0];
      const pgVectorRes = await supabaseStore.matchDriveFilesByVectorWithStatus(
        options.userEmail,
        embedModelKey,
        queryVector,
        Boolean(options.includeTrash),
        120,
        {
          mimePrefix: options.mimePrefix ?? null,
          modifiedFrom: options.modifiedFrom ?? null,
          modifiedTo: options.modifiedTo ?? null,
        }
      );
      if (pgVectorRes.degraded) {
        degraded = true;
        console.warn(
          JSON.stringify({
            event: "ai_search_degraded",
            stage: "match_drive_files",
            embedModel: embedModelKey,
            error: pgVectorRes.error || "pgvector RPC failed",
          })
        );
      }
      const pgMatches = pgVectorRes.results;

      if (pgMatches.length > 0) {
        const simMap = new Map<string, number>();
        for (const m of pgMatches) {
          simMap.set(m.fileId, m.similarity);
          if (
            m.contentExcerpt &&
            !m.contentExcerpt.startsWith("[Voyage Multimodal")
          ) {
            cachedExcerpts.set(m.fileId, m.contentExcerpt);
          }
        }

        const scored = files.map((file) => ({
          file,
          similarity: simMap.get(file.id) ?? 0,
        }));
        scored.sort((a, b) => b.similarity - a.similarity);

        return {
          ranked: scored,
          usedEmbeddings: true,
          usedPgVector: true,
          degraded,
          cachedExcerpts,
        };
      }
    }
  }

  // Fallback path: in-memory cosine cache (Demo Mode or non-1024 Ollama model)
  // Supports multi-chunk scoring for long documents (merged back to file by max similarity)
  const cache = getEmbeddingCache();
  const embedPool = files.slice(0, 240);
  const fileChunkKeys = new Map<string, string[]>();
  const missingKeys: string[] = [];
  const missingTexts: string[] = [];

  for (const file of embedPool) {
    const excerpt = cachedExcerpts.get(file.id);
    const chunks = buildFileChunksForEmbedding(file, excerpt);
    const keys: string[] = [];
    for (let idx = 0; idx < chunks.length; idx++) {
      const key =
        chunks.length === 1
          ? `${embedModelKey}:${file.id}:${file.modifiedTime}`
          : `${embedModelKey}:${file.id}:${file.modifiedTime}:c${idx}`;
      keys.push(key);
      if (!cache.has(key)) {
        missingKeys.push(key);
        missingTexts.push(chunks[idx]);
      }
    }
    fileChunkKeys.set(file.id, keys);
  }

  const [queryVecs, docVecs] = await Promise.all([
    computeEmbeddings([query], cfg, "RETRIEVAL_QUERY"),
    missingTexts.length > 0
      ? computeEmbeddings(missingTexts, cfg, "RETRIEVAL_DOCUMENT")
      : Promise.resolve([] as number[][]),
  ]);

  if (
    !queryVecs ||
    queryVecs.length !== 1 ||
    !docVecs ||
    docVecs.length !== missingTexts.length
  ) {
    return {
      ranked: files.map((file) => ({ file, similarity: 0 })),
      usedEmbeddings: false,
      usedPgVector: false,
      degraded,
      cachedExcerpts,
    };
  }

  const queryVector = queryVecs[0];
  for (let i = 0; i < missingKeys.length; i++) {
    cache.set(missingKeys[i], docVecs[i]);
  }

  const scored = files.map((file) => {
    const keys = fileChunkKeys.get(file.id) || [
      `${embedModelKey}:${file.id}:${file.modifiedTime}`,
    ];
    let bestSim = 0;
    for (const key of keys) {
      const docVec = cache.get(key);
      if (!docVec) continue;
      const sim = Math.max(0, cosineSimilarity(queryVector, docVec));
      if (sim > bestSim) bestSim = sim;
    }
    return { file, similarity: bestSim };
  });

  scored.sort((a, b) => b.similarity - a.similarity);
  return {
    ranked: scored,
    usedEmbeddings: true,
    usedPgVector: false,
    degraded,
    cachedExcerpts,
  };
}

function isChunkableTextFile(item: DriveItem): boolean {
  if (item.isFolder || item.trashed) return false;
  const mime = item.mimeType.toLowerCase();
  return (
    mime === "application/vnd.google-apps.document" ||
    mime === "application/vnd.google-apps.spreadsheet" ||
    mime.startsWith("text/") ||
    mime.includes("json") ||
    mime.includes("javascript") ||
    mime.includes("xml") ||
    /\.(txt|md|js|ts|tsx|jsx|json|css|html|py|java|go|rs|sql|yaml|yml|csv)$/i.test(
      item.name
    )
  );
}

export async function syncDriveEmbeddingsIndex(
  userEmail: string,
  files: DriveItem[],
  batchSize = 80,
  options?: {
    contentLoader?: (item: DriveItem) => Promise<string | null>;
  }
): Promise<{
  totalFiles: number;
  alreadyIndexed: number;
  newlyIndexed: number;
  chunksIndexed?: number;
  remaining: number;
  embedModel: string;
  rateLimited?: boolean;
  error?: string;
}> {
  const cfg = await getResolvedAiConfig(userEmail);
  const isConfigured =
    Boolean(cfg.voyageApiKey) ||
    (cfg.provider === "gemini" && Boolean(cfg.geminiApiKey)) ||
    (cfg.provider === "openai" && Boolean(cfg.openAiApiKey)) ||
    (cfg.provider === "ollama" &&
      Boolean(cfg.ollamaBaseUrl && cfg.ollamaEmbedModel));

  if (!isConfigured) {
    throw new AiNotConfiguredError(
      "Chưa cấu hình Voyage AI hoặc AI Provider để đồng bộ Vector Index."
    );
  }

  const embedModelKey = getEmbedModelKey(cfg);
  const [indexedMap, existingExcerpts] = await Promise.all([
    supabaseStore.getIndexedFileTimestamps(userEmail, embedModelKey),
    supabaseStore.getExistingExcerptsMap(userEmail),
  ]);

  const missingFiles: DriveItem[] = [];
  const missingTexts: string[] = [];

  for (const file of files) {
    const existingMod = indexedMap.get(file.id);
    const isUpToDate =
      existingMod &&
      Math.abs(
        new Date(existingMod).getTime() - new Date(file.modifiedTime).getTime()
      ) < 2000;
    if (!isUpToDate) {
      missingFiles.push(file);
      const preservedExcerpt = existingExcerpts.get(file.id);
      const baseText = buildFileDocumentText(file);
      missingTexts.push(
        preservedExcerpt ? `${baseText}\n${preservedExcerpt}` : baseText
      );
    }
  }

  const alreadyIndexed = files.length - missingFiles.length;
  const safeBatchSize = Math.max(10, Math.min(120, Math.round(batchSize)));
  const batchFiles = missingFiles.slice(0, safeBatchSize);
  const batchTexts = missingTexts.slice(0, safeBatchSize);

  // Optionally load full text for chunkable text/Docs files in this batch (capped at 6/batch for speed)
  const loadedFullTextMap = new Map<string, string>();
  if (options?.contentLoader && batchFiles.length > 0) {
    const textCandidates = batchFiles
      .filter((f) => isChunkableTextFile(f))
      .slice(0, 6);
    if (textCandidates.length > 0) {
      const loaded = await Promise.all(
        textCandidates.map(async (f) => ({
          id: f.id,
          text: await options.contentLoader!(f).catch(() => null),
        }))
      );
      for (const item of loaded) {
        if (item.text && item.text.trim()) {
          loadedFullTextMap.set(item.id, item.text.trim());
        }
      }
      for (let i = 0; i < batchFiles.length; i++) {
        const fullText = loadedFullTextMap.get(batchFiles[i].id);
        if (fullText && !existingExcerpts.has(batchFiles[i].id)) {
          const baseText = buildFileDocumentText({
            ...batchFiles[i],
            previewContent: fullText.slice(0, 1500),
          });
          batchTexts[i] = baseText;
        }
      }
    }
  }

  let newlyIndexed = 0;
  let chunksIndexed = 0;
  let embedError: string | undefined;
  let rateLimited = false;

  if (batchFiles.length > 0) {
    const embRes = await computeEmbeddingsDetailed(
      batchTexts,
      cfg,
      "RETRIEVAL_DOCUMENT"
    );
    if (embRes.vectors && embRes.vectors.length === batchFiles.length) {
      newlyIndexed = await supabaseStore.upsertDriveEmbeddings(
        userEmail,
        embedModelKey,
        batchFiles.map((file, i) => ({
          fileId: file.id,
          modifiedTime: file.modifiedTime,
          name: file.name,
          mimeType: file.mimeType,
          size: file.size,
          starred: file.starred,
          trashed: file.trashed,
          contentExcerpt:
            existingExcerpts.get(file.id) ??
            loadedFullTextMap.get(file.id)?.slice(0, 2000) ??
            undefined,
          embedding: embRes.vectors![i],
        }))
      );

      // Build and index 300-500 token chunks for any long documents in this batch
      const chunkEntries: Array<{
        file: DriveItem;
        chunkIndex: number;
        chunkText: string;
      }> = [];
      for (const file of batchFiles) {
        const fullText =
          loadedFullTextMap.get(file.id) ||
          existingExcerpts.get(file.id) ||
          (file.previewContent && !file.previewContent.startsWith("data:")
            ? file.previewContent
            : "");
        if (!fullText || estimateTokenCount(fullText) <= DEFAULT_CHUNK_MAX_TOKENS) {
          continue;
        }
        const chunks = buildFileChunksForEmbedding(file, fullText);
        if (chunks.length > 1) {
          chunks.forEach((chunkText, chunkIndex) => {
            chunkEntries.push({ file, chunkIndex, chunkText });
          });
        }
      }

      if (chunkEntries.length > 0) {
        const chunkEmb = await computeEmbeddingsDetailed(
          chunkEntries.map((c) => c.chunkText),
          cfg,
          "RETRIEVAL_DOCUMENT"
        );
        if (chunkEmb.vectors && chunkEmb.vectors.length === chunkEntries.length) {
          chunksIndexed = await supabaseStore.upsertDriveChunks(
            userEmail,
            embedModelKey,
            chunkEntries.map((entry, idx) => ({
              fileId: entry.file.id,
              chunkIndex: entry.chunkIndex,
              modifiedTime: entry.file.modifiedTime,
              mimeType: entry.file.mimeType,
              trashed: entry.file.trashed,
              chunkText: entry.chunkText,
              embedding: chunkEmb.vectors![idx],
            }))
          );
        }
      }
    } else {
      embedError = embRes.error || "Không thể tạo vector embedding.";
      rateLimited = Boolean(embRes.rateLimited);
    }
  }

  return {
    totalFiles: files.length,
    alreadyIndexed,
    newlyIndexed,
    chunksIndexed,
    remaining: Math.max(0, missingFiles.length - newlyIndexed),
    embedModel: embedModelKey,
    ...(rateLimited ? { rateLimited: true } : {}),
    ...(embedError ? { error: embedError } : {}),
  };
}

export function buildRerankDocumentText(
  item: DriveItem,
  cachedExcerpt?: string
): string {
  const base = buildFileDocumentText(item);
  const cleanExcerpt = cachedExcerpt?.trim();
  if (
    cleanExcerpt &&
    !cleanExcerpt.startsWith("[Voyage Multimodal") &&
    !base.includes(cleanExcerpt.slice(0, 80))
  ) {
    return `${base}\nMô tả/Nội dung: ${cleanExcerpt.slice(0, 1500)}`;
  }
  return base;
}

export function buildMediaCaptionPrompt(
  item: DriveItem,
  media: Pick<LoadedMediaForAi, "kind">,
  options?: { detailed?: boolean; question?: string }
): string {
  const isDetailed = Boolean(options?.detailed);
  const bilingualKeywordRule =
    "(5) End with a line `Keywords (VN/EN): ...` listing 6-10 concise search keywords in both Vietnamese and English. LANGUAGE RULE: Write the description strictly in clear, objective English (never output Chinese/CJK characters unless transcribing exact text visible in the image).";

  const kindPrompt = isDetailed
    ? media.kind === "video"
      ? `Inspect this video carefully (visuals, actions, and audio if present) and write a DETAILED, OBJECTIVE description in English covering: (1) Main subjects/objects, appearance, poses, and specific actions happening, (2) Dominant colors & lighting, (3) Setting, background objects, and visual style, (4) All visible text/logos or notable audio (if any), ${bilingualKeywordRule}`
      : media.kind === "gif-storyboard"
        ? `This image is a 2x2 storyboard of 4 sequential frames (top-left -> top-right -> bottom-left -> bottom-right) extracted evenly from an animated GIF. Write a DETAILED, OBJECTIVE description in English of the full animation covering: (1) Main subjects/objects and the complete sequence of movements/actions across the 4 frames, (2) Dominant colors & lighting, (3) Setting, background objects, and style, (4) All visible text/captions/logos (if any), ${bilingualKeywordRule}`
        : media.kind === "video-thumbnail"
          ? `This is a thumbnail frame of a video. Write a DETAILED, OBJECTIVE description in English covering: (1) Main subjects/objects, expressions, poses, and specific actions happening, (2) Dominant colors & lighting, (3) Setting, surrounding objects, and style, (4) All visible text/logos (if any), ${bilingualKeywordRule}`
          : `Inspect this image carefully and write a DETAILED, OBJECTIVE description in English covering: (1) Main subjects/objects, count, appearance, clothing, poses, and specific actions happening, (2) Dominant colors & lighting, (3) Setting, surrounding objects, and style (photo/3D/anime/meme), (4) All visible text/captions/logos (if any), ${bilingualKeywordRule}`
    : media.kind === "video"
      ? `Inspect this video carefully and write a concise, objective 4-5 sentence description in English for accurate search indexing: (1) Main subjects/objects, appearance, poses, and specific actions, (2) Dominant colors & lighting, (3) Setting, objects, and style (real/3D/animated), (4) Visible text/logos or notable audio (if any), ${bilingualKeywordRule}`
      : media.kind === "gif-storyboard"
        ? `This image is a 2x2 storyboard of 4 sequential frames (top-left -> top-right -> bottom-left -> bottom-right) extracted evenly from an animated GIF. Write a concise, objective 4-5 sentence description in English for search indexing covering: (1) Main subjects/objects and the sequence of movements/actions from start to finish, (2) Dominant colors & lighting, (3) Setting, surrounding objects, and style (real/3D/animated/meme), (4) Visible text/captions/logos (if any), ${bilingualKeywordRule}`
        : media.kind === "video-thumbnail"
          ? `This is a video thumbnail. Write a concise, objective 4-5 sentence description in English for accurate search indexing: (1) Main subjects/objects, count, poses, and specific actions, (2) Dominant colors & lighting, (3) Setting, surrounding objects, and style (photo/3D/animated), (4) All visible text/logos (if any), ${bilingualKeywordRule}`
          : `Inspect this image carefully and write a concise, objective 4-5 sentence description in English for accurate search indexing: (1) Main subjects/objects, appearance, clothing, poses, and specific actions, (2) Dominant colors & lighting, (3) Setting, surrounding objects, and style (photo/3D/animated/meme), (4) All visible text/captions/logos (if any), ${bilingualKeywordRule}`;

  if (options?.question) {
    return isDetailed
      ? `Bạn đang xem trực tiếp tệp "${item.name}". Hãy quan sát thật kỹ hình ảnh và TRẢ LỜI TRỰC TIẾP, CHI TIẾT, CỤ THỂ câu hỏi của người dùng bằng tiếng Việt tự nhiên (TUYỆT ĐỐI KHÔNG chèn chữ Trung Quốc): "${options.question}"`
      : `File name: "${item.name}". ${kindPrompt}\nUser question (answer clearly): ${options.question}`;
  }
  return `File name: "${item.name}". ${kindPrompt}`;
}

async function captionMediaWithAi(
  item: DriveItem,
  media: LoadedMediaForAi,
  cfg: ResolvedAiConfig,
  options?: { detailed?: boolean; question?: string }
): Promise<string | null> {
  const isDetailed = Boolean(options?.detailed);
  const fullPrompt = buildMediaCaptionPrompt(item, media, options);
  const maxTokens = isDetailed ? 750 : 500;

  try {
    if (cfg.provider === "gemini") {
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(cfg.geminiModel)}:generateContent?key=${encodeURIComponent(cfg.geminiApiKey)}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            contents: [
              {
                parts: [
                  { text: fullPrompt },
                  {
                    inlineData: {
                      mimeType: media.mimeType,
                      data: media.base64,
                    },
                  },
                ],
              },
            ],
            generationConfig: { temperature: 0.2, maxOutputTokens: maxTokens },
          }),
        }
      );
      if (!res.ok) return null;
      const data = await res.json();
      const text: string =
        data?.candidates?.[0]?.content?.parts?.[0]?.text || "";
      return text.trim() || null;
    }

    if (cfg.provider === "openai" && media.mimeType.startsWith("image/")) {
      const openAiBase = (cfg.openAiBaseUrl || "https://api.openai.com/v1").replace(
        /\/$/,
        ""
      );
      const res = await fetch(`${openAiBase}/chat/completions`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${cfg.openAiApiKey}`,
        },
        body: JSON.stringify({
          model: cfg.openAiModel,
          max_tokens: maxTokens,
          temperature: 0.2,
          messages: [
            {
              role: "user",
              content: [
                { type: "text", text: fullPrompt },
                {
                  type: "image_url",
                  image_url: {
                    url: `data:${media.mimeType};base64,${media.base64}`,
                  },
                },
              ],
            },
          ],
        }),
      });
      if (!res.ok) return null;
      const data = await res.json();
      const text: string = data?.choices?.[0]?.message?.content || "";
      return text.trim() || null;
    }

    if (
      cfg.provider === "ollama" &&
      cfg.ollamaBaseUrl &&
      cfg.ollamaModel &&
      media.mimeType.startsWith("image/")
    ) {
      const candidateUrls: string[] = [];
      if (
        process.env.NODE_ENV !== "production" &&
        !cfg.ollamaBaseUrl.includes("127.0.0.1") &&
        !cfg.ollamaBaseUrl.includes("localhost")
      ) {
        // In local dev, prefer direct loopback before ngrok to avoid tunnel latency/timeouts
        candidateUrls.push("http://127.0.0.1:11434");
      }
      candidateUrls.push(cfg.ollamaBaseUrl);

      for (const baseUrl of candidateUrls) {
        try {
          const res = await fetch(`${baseUrl}/api/chat`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "ngrok-skip-browser-warning": "true",
            },
            body: JSON.stringify({
              model: cfg.ollamaModel,
              stream: false,
              options: {
                temperature: 0.2,
                num_predict: maxTokens,
              },
              messages: [
                {
                  role: "user",
                  content: fullPrompt,
                  images: [media.base64],
                },
              ],
            }),
            signal: AbortSignal.timeout(90000),
          });
          if (!res.ok) continue;
          const data = (await res.json()) as {
            message?: { content?: string };
          };
          const text = data?.message?.content?.trim();
          if (text) return text;
        } catch {
          // Try next candidate URL
        }
      }
      return null;
    }
  } catch {
    return null;
  }

  return null;
}

export async function analyzeAndIndexMediaBatch(
  userEmail: string,
  files: DriveItem[],
  mediaLoader: (item: DriveItem) => Promise<LoadedMediaForAi | null>,
  batchSize = 4,
  skipFileIds: string[] = []
): Promise<{
  totalMedia: number;
  alreadyCaptioned: number;
  analyzedNow: number;
  remaining: number;
  analyzedNames: string[];
  processedIds: string[];
  mode?: "voyage-multimodal" | "llm-caption";
  rateLimited?: boolean;
  error?: string;
}> {
  const cfg = await getResolvedAiConfig(userEmail);
  const useVoyageMultimodal = Boolean(
    cfg.voyageApiKey && /multimodal/i.test(cfg.voyageEmbedModel || "")
  );
  const supportsLlmVision =
    (cfg.provider === "gemini" && Boolean(cfg.geminiApiKey)) ||
    (cfg.provider === "openai" && Boolean(cfg.openAiApiKey)) ||
    (cfg.provider === "ollama" && Boolean(cfg.ollamaBaseUrl && cfg.ollamaModel));

  if (!useVoyageMultimodal && !supportsLlmVision) {
    throw new AiNotConfiguredError(
      "Tính năng quét nội dung Ảnh/Video cần Voyage Multimodal (voyage-multimodal-3.5), Gemini API hoặc OpenAI API."
    );
  }

  const embedModelKey = getEmbedModelKey(cfg);
  const mediaFiles = files.filter((f) => {
    if (f.isFolder || f.trashed) return false;
    const m = f.mimeType.toLowerCase();
    return (
      (m.startsWith("image/") && m !== "image/svg+xml") || m.startsWith("video/")
    );
  });

  const useOllamaVisionCaption = Boolean(
    cfg.provider === "ollama" && cfg.ollamaBaseUrl && cfg.ollamaModel
  );
  const [captionedSet, existingExcerpts] = await Promise.all([
    supabaseStore.getCaptionedFileIds(
      userEmail,
      embedModelKey,
      useOllamaVisionCaption
    ),
    supabaseStore.getExistingExcerptsMap(userEmail),
  ]);
  const skipSet = new Set(skipFileIds);
  const pending = mediaFiles.filter(
    (f) => !captionedSet.has(f.id) && !skipSet.has(f.id)
  );
  // When Ollama Vision generates rich Vietnamese captions per image, keep batch at 2 to stay well under Vercel 60s timeout
  const maxBatch = useOllamaVisionCaption ? 2 : useVoyageMultimodal ? 16 : 6;
  const batch = pending.slice(0, Math.max(1, Math.min(batchSize, maxBatch)));
  const batchIds = batch.map((f) => f.id);

  // Fast, direct visual vector path: Voyage Multimodal 3.5 (and optionally enriched with Ollama Vision Vietnamese captions!)
  if (useVoyageMultimodal) {
    const loadedItems: Array<{
      file: DriveItem;
      media: LoadedMediaForAi | null;
      caption?: string | null;
    }> = [];

    if (useOllamaVisionCaption) {
      // Generate rich Vietnamese description per image using local Ollama Vision (e.g. qwen2.5vl:7b)
      for (const file of batch) {
        const media = await mediaLoader(file);
        const validMedia = media && media.base64 ? media : null;
        let caption: string | null = null;
        if (validMedia && validMedia.mimeType.startsWith("image/")) {
          caption = await captionMediaWithAi(file, validMedia, cfg);
        }
        loadedItems.push({ file, media: validMedia, caption });
      }
    } else {
      await Promise.all(
        batch.map(async (file) => {
          const media = await mediaLoader(file);
          loadedItems.push({
            file,
            media: media && media.base64 ? media : null,
            caption: null,
          });
        })
      );
    }

    if (loadedItems.length === 0) {
      return {
        totalMedia: mediaFiles.length,
        alreadyCaptioned: mediaFiles.length - pending.length,
        analyzedNow: 0,
        remaining: 0,
        analyzedNames: [],
        processedIds: batchIds,
        mode: "voyage-multimodal",
      };
    }

    if (
      useOllamaVisionCaption &&
      loadedItems.some((x) => x.media?.mimeType.startsWith("image/")) &&
      loadedItems.every((x) => !x.caption)
    ) {
      return {
        totalMedia: mediaFiles.length,
        alreadyCaptioned: mediaFiles.length - pending.length,
        analyzedNow: 0,
        remaining: pending.length,
        analyzedNames: [],
        processedIds: [],
        mode: "voyage-multimodal",
        error:
          "Ollama Vision không phản hồi (kiểm tra Ollama & ngrok đang chạy).",
      };
    }

    const ALLOWED_IMAGE_MIMES = new Set([
      "image/jpeg",
      "image/png",
      "image/webp",
      "image/gif",
    ]);

    const inputs = loadedItems.map(({ file, media, caption }) => {
      const cleanMime = media ? media.mimeType.split(";")[0].trim().toLowerCase() : "";
      const bestCaption = caption || existingExcerpts.get(file.id) || null;
      const docText = bestCaption
        ? buildFileDocumentText({ ...file, previewContent: bestCaption })
        : buildFileDocumentText(file);
      if (media && ALLOWED_IMAGE_MIMES.has(cleanMime)) {
        return {
          content: [
            { type: "text", text: docText },
            {
              type: "image_base64",
              image_base64: `data:${cleanMime};base64,${media.base64}`,
            },
          ],
        };
      }
      // Fallback to text-only input if thumbnail isn't available so progress never stalls
      return {
        content: [{ type: "text", text: docText }],
      };
    });

    const res = await fetch("https://api.voyageai.com/v1/multimodalembeddings", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${cfg.voyageApiKey}`,
      },
      body: JSON.stringify({
        model: cfg.voyageEmbedModel || "voyage-multimodal-3.5",
        input_type: "document",
        output_dimension: EMBED_DIMENSIONS,
        inputs,
      }),
    });

    if (!res.ok) {
      const errData = (await res.json().catch(() => ({}))) as {
        detail?: string;
        error?: { message?: string };
      };
      return {
        totalMedia: mediaFiles.length,
        alreadyCaptioned: mediaFiles.length - pending.length,
        analyzedNow: 0,
        remaining: pending.length,
        analyzedNames: [],
        processedIds: [],
        mode: "voyage-multimodal",
        rateLimited:
          res.status === 429 ||
          res.status === 502 ||
          res.status === 503 ||
          res.status === 504,
        error:
          errData?.detail ||
          errData?.error?.message ||
          `Voyage Multimodal lỗi (${res.status})`,
      };
    }

    const data = (await res.json()) as {
      data?: Array<{ index: number; embedding: number[] }>;
    };
    const sorted = (data.data || []).sort((a, b) => a.index - b.index);
    const vectors = sorted.map((d) => d.embedding);

    let upserted = 0;
    if (vectors.length === loadedItems.length) {
      upserted = await supabaseStore.upsertDriveEmbeddings(
        userEmail,
        embedModelKey,
        loadedItems.map(({ file, media, caption }, i) => {
          const preserved = caption || existingExcerpts.get(file.id);
          return {
            fileId: file.id,
            modifiedTime: file.modifiedTime,
            name: file.name,
            mimeType: file.mimeType,
            size: file.size,
            starred: file.starred,
            trashed: file.trashed,
            contentExcerpt: preserved
              ? preserved
              : media
                ? `[Voyage Multimodal Visual Vector · ${media.kind || "media"}]`
                : `[Voyage Multimodal Text Vector]`,
            embedding: vectors[i],
          };
        })
      );
    }

    return {
      totalMedia: mediaFiles.length,
      alreadyCaptioned: mediaFiles.length - pending.length,
      analyzedNow: upserted,
      remaining: Math.max(0, pending.length - batch.length),
      analyzedNames: loadedItems.map((r) => r.file.name),
      processedIds: batchIds,
      mode: "voyage-multimodal",
    };
  }

  const captionedRows: Array<{ file: DriveItem; caption: string }> = [];

  for (const file of batch) {
    const media = await mediaLoader(file);
    if (!media) continue;
    const caption = await captionMediaWithAi(file, media, cfg);
    if (caption) {
      captionedRows.push({ file, caption });
    }
  }

  if (captionedRows.length > 0) {
    const textsToEmbed = captionedRows.map(({ file, caption }) =>
      buildFileDocumentText({ ...file, previewContent: caption })
    );
    const vectors = await computeEmbeddings(textsToEmbed, cfg);

    if (vectors && vectors.length === captionedRows.length) {
      await supabaseStore.upsertDriveEmbeddings(
        userEmail,
        embedModelKey,
        captionedRows.map(({ file, caption }, i) => ({
          fileId: file.id,
          modifiedTime: file.modifiedTime,
          name: file.name,
          mimeType: file.mimeType,
          size: file.size,
          starred: file.starred,
          trashed: file.trashed,
          contentExcerpt: caption,
          embedding: vectors[i],
        }))
      );
    }
  }

  return {
    totalMedia: mediaFiles.length,
    alreadyCaptioned: mediaFiles.length - pending.length,
    analyzedNow: captionedRows.length,
    remaining: Math.max(0, pending.length - batch.length),
    analyzedNames: captionedRows.map((r) => r.file.name),
    processedIds: batchIds,
    mode: "llm-caption",
  };
}

/**
 * Automatically indexes newly uploaded files into Supabase pgvector (metadata + text chunks + media vision caption).
 * Designed to run right after POST /api/drive/files via Next.js `after()` without blocking the upload response.
 */
export async function syncUploadedFilesToIndex(
  userEmail: string,
  uploadedItems: DriveItem[],
  options: {
    contentLoader: (item: DriveItem) => Promise<string | null>;
    mediaLoader: (item: DriveItem) => Promise<LoadedMediaForAi | null>;
  }
): Promise<{ indexedMetadata: number; analyzedMedia: number }> {
  if (!userEmail || uploadedItems.length === 0 || !supabaseStore.isConfigured()) {
    return { indexedMetadata: 0, analyzedMedia: 0 };
  }

  let indexedMetadata = 0;
  let analyzedMedia = 0;

  try {
    const metaStats = await syncDriveEmbeddingsIndex(
      userEmail,
      uploadedItems,
      Math.max(10, uploadedItems.length),
      { contentLoader: options.contentLoader }
    );
    indexedMetadata = metaStats.newlyIndexed;
  } catch (err) {
    console.warn("[syncUploadedFilesToIndex] metadata sync skipped:", err);
  }

  const mediaItems = uploadedItems.filter((f) => {
    if (f.isFolder || f.trashed) return false;
    const m = f.mimeType.toLowerCase();
    return (
      (m.startsWith("image/") && m !== "image/svg+xml") || m.startsWith("video/")
    );
  });

  if (mediaItems.length > 0) {
    try {
      const mediaStats = await analyzeAndIndexMediaBatch(
        userEmail,
        mediaItems,
        options.mediaLoader,
        Math.min(4, mediaItems.length)
      );
      analyzedMedia = mediaStats.analyzedNow;
    } catch (err) {
      console.warn("[syncUploadedFilesToIndex] media sync skipped:", err);
    }
  }

  return { indexedMetadata, analyzedMedia };
}

/**
 * Helper for the Tool-Calling Agent: searches Drive using pgvector HNSW (or RAM cosine cache)
 * plus optional deterministic type filter, sort, and exact limit.
 */
export async function searchDriveForAgent(params: {
  query: string;
  files: DriveItem[];
  userEmail?: string;
  fileType?: "all" | "image" | "video" | "pdf" | "doc" | "spreadsheet" | "archive" | "folder";
  sortBy?: "relevance" | "newest" | "oldest" | "largest" | "smallest";
  limit?: number;
  includeTrash?: boolean;
  modifiedFrom?: string;
  modifiedTo?: string;
  history?: AiConversationTurnInput[];
}): Promise<{
  totalScanned: number;
  usedEmbeddings: boolean;
  usedPgVector: boolean;
  degraded?: boolean;
  items: Array<DriveItem & { similarity?: number; cachedExcerpt?: string }>;
}> {
  const {
    query,
    files,
    userEmail,
    history,
  } = params;

  const cfg = await getResolvedAiConfig(userEmail);
  const analyzed = query.trim()
    ? await analyzeQuery(query, history || [], { cfg })
    : null;

  const fileType = params.fileType ?? analyzed?.file_type ?? "all";
  const sortBy = params.sortBy ?? analyzed?.sort ?? "relevance";
  const limit = params.limit ?? analyzed?.limit ?? 10;
  const includeTrash = params.includeTrash ?? analyzed?.include_trash ?? false;
  const modifiedFrom = params.modifiedFrom ?? analyzed?.date_range?.from;
  const modifiedTo = params.modifiedTo ?? analyzed?.date_range?.to;

  const semanticParts = analyzed
    ? [analyzed.semantic_query, ...analyzed.synonyms].filter(Boolean)
    : [];
  const embeddingQuery =
    semanticParts.length > 0 ? semanticParts.join(" ") : query || "files";
  const lexicalQuery =
    analyzed?.source === "llm" && analyzed.keywords.length > 0
      ? `${query} ${analyzed.keywords.join(" ")}`.trim()
      : query;

  const mimePrefix = fileTypeToMimePrefix(fileType);
  const { ranked, usedEmbeddings, usedPgVector, degraded: vecDegraded, cachedExcerpts } =
    await rankByVectorSimilarity(embeddingQuery, files, cfg, {
      userEmail,
      includeTrash,
      mimePrefix,
      modifiedFrom: modifiedFrom ?? null,
      modifiedTo: modifiedTo ?? null,
    });
  let degraded = vecDegraded;

  let filtered = ranked;
  if (fileType && fileType !== "all") {
    filtered = ranked.filter(({ file }) => {
      const m = file.mimeType.toLowerCase();
      const n = file.name.toLowerCase();
      if (fileType === "folder") return file.isFolder;
      if (file.isFolder) return false;
      if (fileType === "image") return m.startsWith("image/");
      if (fileType === "video") return m.startsWith("video/");
      if (fileType === "pdf") return m === "application/pdf" || n.endsWith(".pdf");
      if (fileType === "spreadsheet")
        return m.includes("spreadsheet") || m.includes("excel") || /\.(xlsx|xls|csv)$/.test(n);
      if (fileType === "archive")
        return /\.(zip|rar|7z|tar|gz)$/.test(n) || m.includes("zip") || m.includes("rar");
      if (fileType === "doc")
        return (
          m.startsWith("text/") ||
          m.includes("document") ||
          m.includes("presentation") ||
          /\.(docx?|pptx?|md|txt|js|ts|json)$/.test(n)
        );
      return true;
    });
  }

  if (modifiedFrom) {
    const fromMs = new Date(modifiedFrom).getTime();
    if (!Number.isNaN(fromMs)) {
      filtered = filtered.filter(
        ({ file }) => new Date(file.modifiedTime).getTime() >= fromMs
      );
    }
  }
  if (modifiedTo) {
    const toMs = new Date(modifiedTo).getTime();
    if (!Number.isNaN(toMs)) {
      filtered = filtered.filter(
        ({ file }) => new Date(file.modifiedTime).getTime() <= toMs
      );
    }
  }

  if (sortBy === "largest") {
    filtered = [...filtered].sort((a, b) => b.file.size - a.file.size);
  } else if (sortBy === "smallest") {
    filtered = [...filtered].sort((a, b) => a.file.size - b.file.size);
  } else if (sortBy === "newest") {
    filtered = [...filtered].sort(
      (a, b) =>
        new Date(b.file.modifiedTime).getTime() -
        new Date(a.file.modifiedTime).getTime()
    );
  } else if (sortBy === "oldest") {
    filtered = [...filtered].sort(
      (a, b) =>
        new Date(a.file.modifiedTime).getTime() -
        new Date(b.file.modifiedTime).getTime()
    );
  } else {
    // Stage 1: Scale-invariant Reciprocal Rank Fusion (RRF) of dense vector list + lexical list
    const vectorList = filtered
      .filter((e) => e.similarity > 0)
      .sort((a, b) => b.similarity - a.similarity)
      .map((e) => e.file.id);

    const byId = new Map(filtered.map((e) => [e.file.id, e]));
    let lexicalList: string[] = [];

    // Prefer Postgres pg_trgm + tsvector RPC when Supabase is configured; fall back to in-memory computeLexicalScore
    if (userEmail && supabaseStore.isConfigured() && lexicalQuery.trim()) {
      const embedModelKey = getEmbedModelKey(cfg);
      const pgLexRes = await supabaseStore.matchDriveFilesLexicalWithStatus(
        userEmail,
        embedModelKey,
        lexicalQuery,
        includeTrash,
        RRF_RERANK_TOP_N,
        {
          mimePrefix,
          modifiedFrom: modifiedFrom ?? null,
          modifiedTo: modifiedTo ?? null,
        }
      );
      if (pgLexRes.degraded) {
        degraded = true;
        console.warn(
          JSON.stringify({
            event: "ai_search_degraded",
            stage: "match_drive_files_lexical",
            embedModel: embedModelKey,
            error: pgLexRes.error || "lexical RPC failed",
          })
        );
      }
      for (const row of pgLexRes.results) {
        if (byId.has(row.fileId)) {
          lexicalList.push(row.fileId);
          if (
            row.contentExcerpt &&
            !row.contentExcerpt.startsWith("[Voyage Multimodal") &&
            !cachedExcerpts.has(row.fileId)
          ) {
            cachedExcerpts.set(row.fileId, row.contentExcerpt);
          }
        }
      }
    }

    if (lexicalList.length === 0) {
      lexicalList = filtered
        .map((entry) => ({
          id: entry.file.id,
          lex: computeLexicalScore(
            lexicalQuery,
            entry.file,
            cachedExcerpts.get(entry.file.id)
          ),
        }))
        .filter((e) => e.lex > 0)
        .sort((a, b) => b.lex - a.lex)
        .map((e) => e.id);
    }

    const fused = rrfFuse(
      [vectorList, lexicalList].filter((l) => l.length > 0),
      RRF_K
    );

    if (fused.length > 0) {
      const maxRrf = fused[0].score || 1;
      filtered = fused
        .slice(0, RRF_RERANK_TOP_N)
        .map(({ id, score }) => {
          const entry = byId.get(id);
          if (!entry) return null;
          return {
            file: entry.file,
            similarity: Math.min(1, score / maxRrf),
          };
        })
        .filter((e): e is { file: DriveItem; similarity: number } => e !== null);
    } else {
      filtered = filtered.slice(0, RRF_RERANK_TOP_N);
    }

    // Stage 2: Cross-Encoder Reranking with Voyage AI (top-N from RRF)
    const isMultimodalModel = Boolean(
      cfg.voyageApiKey && /multimodal/i.test(cfg.voyageEmbedModel || "")
    );
    const hasRichTextCaptionsInPool = filtered.some((e) => {
      const ex = cachedExcerpts.get(e.file.id);
      return Boolean(
        (ex && !ex.startsWith("[Voyage Multimodal")) ||
          e.file.description ||
          (e.file.previewContent && !e.file.previewContent.startsWith("data:"))
      );
    });

    if (
      cfg.voyageApiKey &&
      cfg.useVoyageRerank &&
      (!isMultimodalModel || hasRichTextCaptionsInPool) &&
      query.trim() &&
      filtered.length > 1
    ) {
      const rerankPool = filtered.slice(0, RRF_RERANK_TOP_N);
      const documents = rerankPool.map((entry) =>
        buildRerankDocumentText(entry.file, cachedExcerpts.get(entry.file.id))
      );
      try {
        const rerankRes = await fetch("https://api.voyageai.com/v1/rerank", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${cfg.voyageApiKey}`,
          },
          body: JSON.stringify({
            model:
              !cfg.voyageRerankModel || /^rerank-2\.5/i.test(cfg.voyageRerankModel)
                ? "rerank-3"
                : cfg.voyageRerankModel,
            query: query.trim(),
            documents,
            top_k: Math.min(Math.max(1, Math.min(limit, 50)), documents.length),
          }),
          signal: AbortSignal.timeout(12000),
        });
        if (rerankRes.ok) {
          const rerankData = (await rerankRes.json()) as {
            data?: Array<{ index: number; relevance_score: number }>;
          };
          if (Array.isArray(rerankData.data) && rerankData.data.length > 0) {
            const reranked = rerankData.data
              .filter(
                (r) =>
                  r.index >= 0 &&
                  r.index < rerankPool.length &&
                  r.relevance_score >= RERANK_MIN_RELEVANCE_SCORE
              )
              .map((r) => ({
                file: rerankPool[r.index].file,
                similarity: Math.max(0, Math.min(1, r.relevance_score)),
              }));
            filtered = reranked;
          }
        }
      } catch {
        // Gracefully fall back to RRF ranking if rerank times out or errors
      }
    }
  }

  const clampedLimit = Math.max(1, Math.min(limit, 50));
  const topSlice = filtered.slice(0, clampedLimit);

  // Hydrate any missing cached excerpts for the final top-K results (important when
  // sortBy is oldest/largest/smallest and selected files sit beyond the initial 250-file window)
  if (userEmail && supabaseStore.isConfigured() && topSlice.length > 0) {
    const missingIds = topSlice
      .map((e) => e.file.id)
      .filter((id) => !cachedExcerpts.has(id));
    if (missingIds.length > 0) {
      const extra = await supabaseStore.getExistingExcerptsMap(
        userEmail,
        missingIds
      );
      for (const [id, text] of extra.entries()) {
        cachedExcerpts.set(id, text);
      }
    }
  }

  const top = topSlice.map(({ file, similarity }) => ({
    ...file,
    previewContent: undefined,
    similarity: usedEmbeddings ? Math.round(similarity * 100) : undefined,
    cachedExcerpt: cachedExcerpts.get(file.id),
  }));

  return {
    totalScanned: files.length,
    usedEmbeddings,
    usedPgVector,
    ...(degraded ? { degraded: true } : {}),
    items: top,
  };
}

const EXCERPT_DETAIL_MARKER = "\n[Chi tiết bổ sung]: ";
const MAX_MERGED_EXCERPT_CHARS = 2500;

/**
 * Merges a targeted detailed Q&A answer into an existing base description instead of overwriting it,
 * preserving the original summary + VN/EN keywords. Only overwrites when there is no base description
 * or the user explicitly asks to re-scan from scratch.
 */
export function mergeDetailedExcerpt(
  existing: string | undefined,
  newCaption: string,
  options: { question?: string; forceOverwrite?: boolean } = {}
): string {
  const cleanNew = newCaption.trim();
  if (!cleanNew) return existing?.trim() || "";

  const cleanExisting = existing?.trim() || "";
  const wantsFreshRescan = Boolean(
    options.forceOverwrite ||
      !options.question ||
      /quét lại|quet lai|mô tả lại từ đầu|mo ta lai tu dau|re-?scan/i.test(
        options.question
      )
  );

  if (
    !cleanExisting ||
    cleanExisting.startsWith("[Voyage Multimodal") ||
    wantsFreshRescan
  ) {
    return cleanNew.slice(0, MAX_MERGED_EXCERPT_CHARS);
  }

  if (cleanExisting.includes(cleanNew.slice(0, 80))) {
    return cleanExisting;
  }

  const combined = `${cleanExisting}${EXCERPT_DETAIL_MARKER}${cleanNew}`;
  if (combined.length <= MAX_MERGED_EXCERPT_CHARS) {
    return combined;
  }

  // Keep base description intact (up to 1500 chars) + newest detailed note so excerpt stays bounded
  const markerIdx = cleanExisting.indexOf(EXCERPT_DETAIL_MARKER);
  const basePart = (
    markerIdx >= 0 ? cleanExisting.slice(0, markerIdx) : cleanExisting
  ).slice(0, 1500);
  const budgetForDetail = Math.max(
    200,
    MAX_MERGED_EXCERPT_CHARS - basePart.length - EXCERPT_DETAIL_MARKER.length
  );
  return `${basePart}${EXCERPT_DETAIL_MARKER}${cleanNew.slice(0, budgetForDetail)}`;
}

/**
 * Helper for the Tool-Calling Agent: inspects a single file's real content (text/code/Docs/PDF/image/video)
 * and caches the extracted description into Supabase pgvector when available.
 */
export async function inspectSingleFileForAgent(params: {
  file: DriveItem;
  userEmail?: string;
  question?: string;
  detailed?: boolean;
  contentLoader: (item: DriveItem) => Promise<string | null>;
  mediaLoader: (item: DriveItem) => Promise<LoadedMediaForAi | null>;
}): Promise<{ content: string; source: string }> {
  const { file, userEmail, question, detailed, contentLoader, mediaLoader } = params;
  const cfg = await getResolvedAiConfig(userEmail);
  const embedModelKey = getEmbedModelKey(cfg);

  // 1. Try text/code/Google Docs/Sheets content first
  const text = await contentLoader(file);
  if (text) {
    if (userEmail && supabaseStore.isConfigured()) {
      supabaseStore
        .updateContentExcerpt(userEmail, embedModelKey, file.id, text)
        .catch(() => {});
      if (estimateTokenCount(text) > DEFAULT_CHUNK_MAX_TOKENS) {
        const chunks = buildFileChunksForEmbedding(file, text);
        if (chunks.length > 1) {
          computeEmbeddings(chunks, cfg, "RETRIEVAL_DOCUMENT")
            .then((vecs) => {
              if (!vecs || vecs.length !== chunks.length) return;
              return supabaseStore.upsertDriveChunks(
                userEmail,
                embedModelKey,
                chunks.map((chunkText, chunkIndex) => ({
                  fileId: file.id,
                  chunkIndex,
                  modifiedTime: file.modifiedTime,
                  mimeType: file.mimeType,
                  trashed: file.trashed,
                  chunkText,
                  embedding: vecs[chunkIndex],
                }))
              );
            })
            .catch(() => {});
        }
      }
    }
    return { content: text.slice(0, 12000), source: "text-content" };
  }

  // 2. Fetch existing saved description (scoped to this single fileId)
  let savedExcerpt: string | undefined;
  if (userEmail && supabaseStore.isConfigured()) {
    const existingExcerpts = await supabaseStore.getExistingExcerptsMap(
      userEmail,
      [file.id]
    );
    savedExcerpt = existingExcerpts.get(file.id);
    if (!detailed && savedExcerpt) {
      return {
        content: question
          ? `Mô tả đã lưu của tệp "${file.name}": ${savedExcerpt}`
          : savedExcerpt,
        source: "saved-description",
      };
    }
  }

  // 3. Try multimodal media (image, video <= 15MB, video thumbnail, PDF <= 10MB)
  const media = await mediaLoader(file);
  if (media) {
    const caption = await captionMediaWithAi(file, media, cfg, {
      detailed,
      question,
    });
    if (caption) {
      // Cache into pgvector: append detailed Q&A note onto existing base description instead of wiping it
      if (userEmail && supabaseStore.isConfigured()) {
        const mergedExcerpt = mergeDetailedExcerpt(savedExcerpt, caption, {
          question,
        });
        const vecs = await computeEmbeddings(
          [buildFileDocumentText({ ...file, previewContent: mergedExcerpt })],
          cfg
        );
        if (vecs && vecs[0]?.length === EMBED_DIMENSIONS) {
          await supabaseStore.upsertDriveEmbeddings(userEmail, embedModelKey, [
            {
              fileId: file.id,
              modifiedTime: file.modifiedTime,
              name: file.name,
              mimeType: file.mimeType,
              size: file.size,
              starred: file.starred,
              trashed: file.trashed,
              contentExcerpt: mergedExcerpt,
              embedding: vecs[0],
            },
          ]);
        }
      }
      return {
        content: question
          ? `Mô tả nội dung (${media.kind || "media"}): ${caption}`
          : caption,
        source: media.kind || "media",
      };
    }
  }

  return {
    content: `Không thể đọc nội dung nhị phân của tệp "${file.name}" (${file.mimeType}, ${(file.size / (1024 * 1024)).toFixed(2)} MB). Chỉ có metadata.`,
    source: "metadata-only",
  };
}

/**
 * Updates a file's stored description (content_excerpt) in Supabase pgvector
 * and immediately re-embeds it with the active embedding model so search reflects the correction.
 */
export async function updateFileDescriptionForAgent(params: {
  file: DriveItem;
  userEmail?: string;
  description: string;
}): Promise<{ ok: boolean; embedModel?: string; error?: string }> {
  const { file, userEmail, description } = params;
  const cleanDesc = description.trim();
  if (!cleanDesc) {
    return { ok: false, error: "Nội dung mô tả mới không được để trống." };
  }
  if (!userEmail || !supabaseStore.isConfigured()) {
    return {
      ok: false,
      error: "Cần đăng nhập Google Drive và cấu hình Supabase để lưu mô tả tệp.",
    };
  }

  const cfg = await getResolvedAiConfig(userEmail);
  const embedModelKey = getEmbedModelKey(cfg);
  const vecs = await computeEmbeddings(
    [buildFileDocumentText({ ...file, previewContent: cleanDesc })],
    cfg,
    "RETRIEVAL_DOCUMENT"
  );

  if (vecs && vecs[0]?.length === EMBED_DIMENSIONS) {
    await supabaseStore.upsertDriveEmbeddings(userEmail, embedModelKey, [
      {
        fileId: file.id,
        modifiedTime: file.modifiedTime,
        name: file.name,
        mimeType: file.mimeType,
        size: file.size,
        starred: file.starred,
        trashed: file.trashed,
        contentExcerpt: cleanDesc,
        embedding: vecs[0],
      },
    ]);
  } else {
    await supabaseStore.updateContentExcerpt(
      userEmail,
      embedModelKey,
      file.id,
      cleanDesc
    );
  }

  return { ok: true, embedModel: embedModelKey };
}

interface LlmRagOutput {
  answer?: string;
  interpretedIntent?: string;
  explanation?: string;
  matches?: Array<{
    id: string;
    relevanceScore: number;
    matchReason: string;
  }>;
}

interface HydratedMediaPart {
  fileId: string;
  fileName: string;
  mimeType: string;
  base64: string;
  kind: "image" | "gif-storyboard" | "video" | "video-thumbnail" | "pdf";
}

interface QueryConstraints {
  requestedCount?: number;
  wantsAll: boolean;
  sortPreference?: "size_desc" | "size_asc" | "newest" | "oldest";
  typeMatcher?: (item: DriveItem) => boolean;
  typeLabel?: string;
}

export function extractQueryConstraints(query: string): QueryConstraints {
  const lower = query.toLowerCase();

  // Remove size/time/year numbers so they are never mistaken for file counts
  const cleanedForCount = lower
    .replace(/\b\d+(?:[.,]\d+)?\s*(?:kb|mb|gb|tb|bytes?)\b/gi, " ")
    .replace(/\b(?:19|20)\d{2}\b/g, " ")
    .replace(/\b\d+\s*(?:ngày|ngay|tuần|tuan|tháng|thang|năm|nam|giờ|gio|phút|phut|days?|weeks?|months?|years?)\b/gi, " ")
    .replace(/\bq[1-4]\b/gi, " ");

  let requestedCount: number | undefined;
  const countPatterns = [
    /\btop\s+(\d{1,3})\b/i,
    /\b(\d{1,3})\s*(?:file|files|tệp|tep|tập tin|tap tin|ảnh|anh|hình|hinh|image|images|photo|photos|video|videos|clip|mp4|pdf|tài liệu|tai lieu|thư mục|thu muc|folder|folders|mục|muc|cái|cai|kết quả|ket qua)\b/i,
    /\b(?:lấy|lay|tìm|tim|cho tôi|cho toi|liệt kê|liet ke|hiện|hien|show|list|get|find)\s+(?:đúng\s+|ra\s+)?(\d{1,3})\b/i,
  ];

  for (const pattern of countPatterns) {
    const match = cleanedForCount.match(pattern);
    if (match) {
      const n = parseInt(match[1], 10);
      if (n >= 1 && n <= 100) {
        requestedCount = n;
        break;
      }
    }
  }

  const wantsAll =
    !requestedCount &&
    /(?:tất cả|tat ca|toàn bộ|toan bo|\ball\b)/i.test(lower);

  let sortPreference: QueryConstraints["sortPreference"];
  if (/(?:nặng nhất|nang nhat|lớn nhất|lon nhat|dung lượng lớn|largest|biggest|heaviest)/i.test(lower)) {
    sortPreference = "size_desc";
  } else if (/(?:nhẹ nhất|nhe nhat|nhỏ nhất|nho nhat|smallest|lightest)/i.test(lower)) {
    sortPreference = "size_asc";
  } else if (/(?:mới nhất|moi nhat|gần đây nhất|gan day nhat|latest|newest|recent)/i.test(lower)) {
    sortPreference = "newest";
  } else if (/(?:cũ nhất|cu nhat|lâu nhất|lau nhat|oldest)/i.test(lower)) {
    sortPreference = "oldest";
  }

  let typeMatcher: ((item: DriveItem) => boolean) | undefined;
  let typeLabel: string | undefined;

  if (/(?:^|\s)(?:video|mp4|clip|mov|webm)(?:\s|$)/i.test(lower)) {
    typeMatcher = (i) => !i.isFolder && i.mimeType.startsWith("video/");
    typeLabel = "video";
  } else if (/(?:^|\s)(?:ảnh|anh|hình|hinh|image|images|photo|photos|jpg|jpeg|png|webp|gif)(?:\s|$)/i.test(lower)) {
    typeMatcher = (i) => !i.isFolder && i.mimeType.startsWith("image/");
    typeLabel = "hình ảnh";
  } else if (/(?:^|\s)pdf(?:\s|$)/i.test(lower)) {
    typeMatcher = (i) =>
      !i.isFolder &&
      (i.mimeType === "application/pdf" || i.name.toLowerCase().endsWith(".pdf"));
    typeLabel = "PDF";
  } else if (/(?:^|\s)(?:thư mục|thu muc|folder|folders)(?:\s|$)/i.test(lower)) {
    typeMatcher = (i) => i.isFolder;
    typeLabel = "thư mục";
  } else if (/(?:^|\s)(?:zip|rar|7z|file nén|file nen|nén)(?:\s|$)/i.test(lower)) {
    typeMatcher = (i) =>
      !i.isFolder &&
      (/\.(zip|rar|7z|tar|gz)$/i.test(i.name) ||
        i.mimeType.includes("zip") ||
        i.mimeType.includes("rar"));
    typeLabel = "file nén";
  } else if (/(?:^|\s)(?:excel|xlsx|sheet|bảng tính|bang tinh|csv)(?:\s|$)/i.test(lower)) {
    typeMatcher = (i) =>
      !i.isFolder &&
      (i.mimeType.includes("spreadsheet") ||
        i.mimeType.includes("excel") ||
        /\.(xlsx|xls|csv)$/i.test(i.name));
    typeLabel = "bảng tính";
  }

  return { requestedCount, wantsAll, sortPreference, typeMatcher, typeLabel };
}

export type AnalyzedFileType =
  | "all"
  | "image"
  | "video"
  | "pdf"
  | "doc"
  | "spreadsheet"
  | "archive"
  | "folder";

export type AnalyzedSort =
  | "relevance"
  | "newest"
  | "oldest"
  | "largest"
  | "smallest";

export interface AnalyzedQuery {
  semantic_query: string;
  keywords: string[];
  synonyms: string[];
  file_type: AnalyzedFileType;
  sort: AnalyzedSort;
  limit: number | null;
  include_trash: boolean;
  date_range: { from?: string; to?: string } | null;
  source: "regex" | "llm" | "fallback";
}

const VALID_FILE_TYPES = new Set<AnalyzedFileType>([
  "all",
  "image",
  "video",
  "pdf",
  "doc",
  "spreadsheet",
  "archive",
  "folder",
]);

const VALID_SORTS = new Set<AnalyzedSort>([
  "relevance",
  "newest",
  "oldest",
  "largest",
  "smallest",
]);

const QUERY_ANALYSIS_CACHE = new Map<string, AnalyzedQuery>();
const QUERY_ANALYSIS_CACHE_MAX = 200;

export function clearQueryAnalysisCache(): void {
  QUERY_ANALYSIS_CACHE.clear();
}

function cacheAnalyzedQuery(key: string, value: AnalyzedQuery): void {
  if (QUERY_ANALYSIS_CACHE.size >= QUERY_ANALYSIS_CACHE_MAX) {
    const oldestKey = QUERY_ANALYSIS_CACHE.keys().next().value;
    if (oldestKey !== undefined) {
      QUERY_ANALYSIS_CACHE.delete(oldestKey);
    }
  }
  QUERY_ANALYSIS_CACHE.set(key, value);
}

function mapTypeLabelToFileType(typeLabel?: string): AnalyzedFileType {
  switch (typeLabel) {
    case "video":
      return "video";
    case "hình ảnh":
      return "image";
    case "PDF":
      return "pdf";
    case "thư mục":
      return "folder";
    case "file nén":
      return "archive";
    case "bảng tính":
      return "spreadsheet";
    default:
      return "all";
  }
}

function mapSortPrefToSort(
  pref?: QueryConstraints["sortPreference"]
): AnalyzedSort {
  switch (pref) {
    case "size_desc":
      return "largest";
    case "size_asc":
      return "smallest";
    case "newest":
      return "newest";
    case "oldest":
      return "oldest";
    default:
      return "relevance";
  }
}

function extractDateRangeRegex(
  query: string
): { from?: string; to?: string } | null {
  const lower = query.toLowerCase();
  const isoMatch = lower.match(/\b(20\d{2}-\d{2}-\d{2})\b/);
  if (isoMatch) {
    return {
      from: `${isoMatch[1]}T00:00:00.000Z`,
      to: `${isoMatch[1]}T23:59:59.999Z`,
    };
  }
  const monthYearMatch = lower.match(/\bth[aá]ng\s*(\d{1,2})\s*(?:năm|nam|\/|-)\s*(20\d{2})\b/i);
  if (monthYearMatch) {
    const m = Math.max(1, Math.min(12, parseInt(monthYearMatch[1], 10)));
    const y = parseInt(monthYearMatch[2], 10);
    const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
    const mm = String(m).padStart(2, "0");
    return {
      from: `${y}-${mm}-01T00:00:00.000Z`,
      to: `${y}-${mm}-${String(lastDay).padStart(2, "0")}T23:59:59.999Z`,
    };
  }
  return null;
}

function buildBaselineAnalyzedQuery(
  query: string,
  source: "regex" | "fallback"
): { result: AnalyzedQuery; hasExplicitIntent: boolean } {
  const trimmed = query.trim();
  const constraints = extractQueryConstraints(trimmed);
  const file_type = mapTypeLabelToFileType(constraints.typeLabel);
  const sort = mapSortPrefToSort(constraints.sortPreference);
  const limit = constraints.requestedCount ?? null;
  const include_trash = /(?:thùng rác|thung rac|\btrash\b|đã xóa|da xoa)/i.test(
    trimmed
  );
  const date_range = extractDateRangeRegex(trimmed);
  const keywords = normalizeSearchText(trimmed)
    .split(" ")
    .filter((w) => w.length >= 2 && !LEXICAL_STOP_WORDS.has(w));

  const hasExplicitIntent =
    file_type !== "all" ||
    sort !== "relevance" ||
    limit !== null ||
    include_trash ||
    date_range !== null;

  return {
    hasExplicitIntent,
    result: {
      semantic_query: trimmed,
      keywords,
      synonyms: [],
      file_type,
      sort,
      limit,
      include_trash,
      date_range,
      source,
    },
  };
}

/**
 * Analyzes a user search query into structured semantic query + hard filters.
 * Fast path: deterministic regex (`extractQueryConstraints` + trash/date).
 * Slow path: calls a small LLM once when regex detects no explicit intent,
 * returning strict JSON and falling back to the original query on error.
 * Results are cached by query + recent history key.
 */
export async function analyzeQuery(
  query: string,
  history: AiConversationTurnInput[] = [],
  options: { cfg?: ResolvedAiConfig; userEmail?: string; skipLlm?: boolean } = {}
): Promise<AnalyzedQuery> {
  const trimmed = query.trim();
  const lastHistoryQuery = history.length > 0 ? history[history.length - 1].query.trim() : "";
  const cacheKey = `${trimmed.toLowerCase()}::${lastHistoryQuery.toLowerCase()}`;

  const cached = QUERY_ANALYSIS_CACHE.get(cacheKey);
  if (cached) return cached;

  const { result: regexResult, hasExplicitIntent } = buildBaselineAnalyzedQuery(
    trimmed,
    "regex"
  );

  // Fast path: regex already recognized structured intent
  if (!trimmed || hasExplicitIntent || options.skipLlm) {
    cacheAnalyzedQuery(cacheKey, regexResult);
    return regexResult;
  }

  const cfg = options.cfg ?? (await getResolvedAiConfig(options.userEmail));
  const hasLlmProvider =
    (cfg.provider === "gemini" && Boolean(cfg.geminiApiKey)) ||
    (cfg.provider === "openai" && Boolean(cfg.openAiApiKey)) ||
    (cfg.provider === "ollama" && Boolean(cfg.ollamaBaseUrl && cfg.ollamaModel));

  if (!hasLlmProvider) {
    const fallback: AnalyzedQuery = { ...regexResult, source: "fallback" };
    cacheAnalyzedQuery(cacheKey, fallback);
    return fallback;
  }

  const historyContext =
    history.length > 0
      ? `\nLịch sử gần nhất:\n${history
          .slice(-3)
          .map((h) => `- User: "${h.query}"`)
          .join("\n")}\n`
      : "";

  const prompt = `Phân tích truy vấn tìm kiếm Google Drive thành JSON (KHÔNG giải thích, KHÔNG bọc markdown).
Hôm nay: ${new Date().toISOString().slice(0, 10)}.${historyContext}
Truy vấn hiện tại: "${trimmed}"

Trả về đúng JSON schema:
{
  "semantic_query": "câu tìm kiếm ngữ nghĩa đã làm rõ (nếu là câu nối tiếp như 'thử lại' hoặc 'cái hôm trước' thì kế thừa chủ đề từ lịch sử)",
  "keywords": ["từ khóa chính"],
  "synonyms": ["từ đồng nghĩa tiếng Việt hoặc tiếng Anh hữu ích"],
  "file_type": "all" | "image" | "video" | "pdf" | "doc" | "spreadsheet" | "archive" | "folder",
  "sort": "relevance" | "newest" | "oldest" | "largest" | "smallest",
  "limit": null hoặc số nguyên 1..50,
  "include_trash": false hoặc true,
  "date_range": null hoặc { "from": "ISO-8601", "to": "ISO-8601" }
}`;

  try {
    let rawText = "";
    if (cfg.provider === "gemini") {
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(cfg.geminiModel)}:generateContent?key=${encodeURIComponent(cfg.geminiApiKey)}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: {
              responseMimeType: "application/json",
              temperature: 0,
            },
          }),
          signal: AbortSignal.timeout(4500),
        }
      );
      if (!res.ok) throw new Error(`Gemini analyzeQuery HTTP ${res.status}`);
      const data = await res.json();
      rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text || "";
    } else if (cfg.provider === "openai") {
      const res = await fetch("https://api.openai.com/v1/chat/completions", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${cfg.openAiApiKey}`,
        },
        body: JSON.stringify({
          model: cfg.openAiModel,
          temperature: 0,
          response_format: { type: "json_object" },
          messages: [{ role: "user", content: prompt }],
        }),
        signal: AbortSignal.timeout(4500),
      });
      if (!res.ok) throw new Error(`OpenAI analyzeQuery HTTP ${res.status}`);
      const data = await res.json();
      rawText = data?.choices?.[0]?.message?.content || "";
    } else if (cfg.provider === "ollama") {
      const res = await fetch(`${cfg.ollamaBaseUrl}/api/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model: cfg.ollamaModel,
          stream: false,
          format: "json",
          options: { temperature: 0 },
          messages: [{ role: "user", content: prompt }],
        }),
        signal: AbortSignal.timeout(6000),
      });
      if (!res.ok) throw new Error(`Ollama analyzeQuery HTTP ${res.status}`);
      const data = (await res.json()) as { message?: { content?: string } };
      rawText = data?.message?.content || "";
    }

    const parsed = parseJsonSafe(rawText) as unknown as Partial<AnalyzedQuery>;
    if (!parsed || typeof parsed !== "object") {
      throw new Error("Invalid JSON object");
    }

    const semantic_query =
      typeof parsed.semantic_query === "string" && parsed.semantic_query.trim()
        ? parsed.semantic_query.trim()
        : trimmed;
    const keywords = Array.isArray(parsed.keywords)
      ? parsed.keywords
          .filter((k): k is string => typeof k === "string" && k.trim().length > 0)
          .slice(0, 10)
      : regexResult.keywords;
    const synonyms = Array.isArray(parsed.synonyms)
      ? parsed.synonyms
          .filter((s): s is string => typeof s === "string" && s.trim().length > 0)
          .slice(0, 6)
      : [];
    const file_type: AnalyzedFileType =
      typeof parsed.file_type === "string" &&
      VALID_FILE_TYPES.has(parsed.file_type as AnalyzedFileType)
        ? (parsed.file_type as AnalyzedFileType)
        : "all";
    const sort: AnalyzedSort =
      typeof parsed.sort === "string" &&
      VALID_SORTS.has(parsed.sort as AnalyzedSort)
        ? (parsed.sort as AnalyzedSort)
        : "relevance";
    const limit =
      typeof parsed.limit === "number" &&
      Number.isFinite(parsed.limit) &&
      parsed.limit >= 1 &&
      parsed.limit <= 50
        ? Math.floor(parsed.limit)
        : null;
    const include_trash = Boolean(parsed.include_trash);
    let date_range: { from?: string; to?: string } | null = null;
    if (parsed.date_range && typeof parsed.date_range === "object") {
      const from =
        typeof parsed.date_range.from === "string" &&
        !Number.isNaN(new Date(parsed.date_range.from).getTime())
          ? parsed.date_range.from
          : undefined;
      const to =
        typeof parsed.date_range.to === "string" &&
        !Number.isNaN(new Date(parsed.date_range.to).getTime())
          ? parsed.date_range.to
          : undefined;
      if (from || to) date_range = { from, to };
    }

    const analyzed: AnalyzedQuery = {
      semantic_query,
      keywords,
      synonyms,
      file_type,
      sort,
      limit,
      include_trash,
      date_range,
      source: "llm",
    };
    cacheAnalyzedQuery(cacheKey, analyzed);
    return analyzed;
  } catch {
    const fallback: AnalyzedQuery = { ...regexResult, source: "fallback" };
    cacheAnalyzedQuery(cacheKey, fallback);
    return fallback;
  }
}

function buildRagPrompt(
  query: string,
  candidates: Array<{
    file: DriveItem;
    similarity: number;
    isContextFile: boolean;
    hydratedText?: string | null;
  }>,
  usedEmbeddings: boolean,
  history: AiConversationTurnInput[],
  attachedMedia: HydratedMediaPart[],
  constraints: QueryConstraints
): string {
  const payload = candidates.map((c) => ({
    id: c.file.id,
    name: c.file.name,
    mimeType: c.file.mimeType,
    isFolder: c.file.isFolder,
    isFromPreviousTurn: c.isContextFile,
    sizeMB: Number((c.file.size / (1024 * 1024)).toFixed(2)),
    modifiedTime: c.file.modifiedTime.slice(0, 10),
    starred: c.file.starred,
    trashed: c.file.trashed,
    description: c.file.description || "",
    contentExcerpt:
      c.hydratedText ||
      (c.file.previewContent && !c.file.previewContent.startsWith("data:")
        ? c.file.previewContent.slice(0, 8000)
        : ""),
    ...(usedEmbeddings
      ? { vectorSimilarityPct: Math.round(c.similarity * 100) }
      : {}),
  }));

  const historySection =
    history.length > 0
      ? `\nLịch sử hội thoại gần nhất:\n${history
          .slice(-15)
          .map(
            (h, idx) =>
              `- Lượt ${idx + 1}: Người dùng hỏi "${h.query}" -> AI trả lời: "${(h.answer || "").slice(0, 800)}" (Các tệp đã nhắc tới: ${(h.fileNames || []).join(", ")})`
          )
          .join("\n")}\n`
      : "";

  const mediaKindLabel = (kind: HydratedMediaPart["kind"]) =>
    kind === "video"
      ? "Video đầy đủ (xem cả hình & tiếng)"
      : kind === "gif-storyboard"
        ? "Lưới 4 khung hình đầu–giữa–cuối của ảnh động GIF"
        : kind === "video-thumbnail"
          ? "Ảnh đại diện (thumbnail) của video lớn"
          : kind === "pdf"
            ? "Tài liệu PDF đầy đủ"
            : "Hình ảnh";

  const mediaSection =
    attachedMedia.length > 0
      ? `\nNội dung đa phương tiện đính kèm trực tiếp cho bạn quan sát (theo đúng thứ tự): ${attachedMedia
          .map(
            (m, i) =>
              `Tệp ${i + 1} [${mediaKindLabel(m.kind)}]: "${m.fileName}" (id: ${m.fileId})`
          )
          .join("; ")}. Hãy xem/đọc trực tiếp nội dung đính kèm để mô tả chính xác khi người dùng hỏi!\n`
      : "";

  const countRule = constraints.requestedCount
    ? `3. NGƯỜI DÙNG YÊU CẦU ĐÚNG ${constraints.requestedCount} TỆP. Hãy trả về ĐÚNG ${constraints.requestedCount} tệp phù hợp nhất trong mảng \`matches\` (KHÔNG tự ý dừng ở 10 tệp). Nếu danh sách ứng viên có ít hơn ${constraints.requestedCount} tệp phù hợp, hãy trả về tất cả các tệp phù hợp và nói rõ trong \`answer\` chỉ có X/${constraints.requestedCount} tệp.`
    : constraints.wantsAll
      ? `3. Người dùng yêu cầu liệt kê TẤT CẢ tệp phù hợp. Hãy trả về toàn bộ các tệp phù hợp trong danh sách ứng viên (tối đa 50 tệp), KHÔNG tự ý cắt xuống 10 tệp.`
      : `3. Chọn các tệp thực sự phù hợp (tối đa 15 tệp), sắp xếp theo độ liên quan giảm dần.`;

  return `Bạn là trợ lý AI RAG hội thoại nhiều lượt chuyên tìm kiếm và phân tích tệp Google Drive của người dùng.
Hôm nay là: ${new Date().toISOString().slice(0, 10)}.
${historySection}${mediaSection}
Câu hỏi HIỆN TẠI của người dùng:
"${query}"

Danh sách tệp ứng viên (các tệp có \`isFromPreviousTurn: true\` chính là "các file đó / những file trên" từ lượt hỏi ngay trước):
${JSON.stringify(payload)}

QUY TẮC BẮT BUỘC:
1. Nếu người dùng hỏi nối tiếp bằng đại từ như "các file đó", "những file trên", "file này", "nội dung của chúng là gì", HÃY TẬP TRUNG TRỰC TIẾP vào các tệp có \`isFromPreviousTurn: true\` và đọc \`contentExcerpt\` / nội dung đa phương tiện đính kèm. Nếu người dùng nói "thử lại / tôi vừa thêm", hãy tìm lại theo ĐÚNG chủ đề của lượt ngay trước đó (ưu tiên tệp mới sửa nhất) — TUYỆT ĐỐI KHÔNG lấy nhầm tệp từ các chủ đề cũ hơn không liên quan!
2. Nếu \`contentExcerpt\` có mã nguồn/văn bản hoặc có hình ảnh/video đính kèm, hãy mô tả nội dung THỰC TẾ bên trong vào trường \`answer\`. Nếu không tìm thấy tệp nào khớp chủ đề người dùng hỏi, hãy trả về \`"matches": []\` và nói rõ không tìm thấy (KHÔNG tự ý trả về tệp chủ đề khác).
${countRule}

Trả về JSON hợp lệ theo đúng schema sau (không bọc markdown):
{
  "answer": "Câu trả lời chi tiết, rõ ràng, có cấu trúc gạch đầu dòng (\\n) khi phân tích nhiều tệp hoặc nội dung dài bằng tiếng Việt",
  "interpretedIntent": "Tóm tắt ngắn gọn ý định AI hiểu (tiếng Việt, tối đa 16 từ)",
  "explanation": "1 câu giải thích ngắn gọn (tiếng Việt)",
  "matches": [
    {
      "id": "file-id",
      "relevanceScore": 95,
      "matchReason": "Giải thích ngắn lý do khớp (tiếng Việt, tối đa 16 từ)"
    }
  ]
}`;
}

function parseJsonSafe(rawText: string): LlmRagOutput {
  const cleaned = rawText
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
  try {
    return JSON.parse(cleaned) as LlmRagOutput;
  } catch {
    const start = cleaned.indexOf("{");
    const end = cleaned.lastIndexOf("}");
    if (start !== -1 && end > start) {
      return JSON.parse(cleaned.slice(start, end + 1)) as LlmRagOutput;
    }
    throw new Error("AI trả về định dạng JSON không hợp lệ.");
  }
}

async function callLlm(
  prompt: string,
  cfg: ResolvedAiConfig,
  attachedMedia: HydratedMediaPart[]
): Promise<LlmRagOutput> {
  if (cfg.provider === "gemini") {
    const parts: Array<
      | { text: string }
      | { inlineData: { mimeType: string; data: string } }
    > = [{ text: prompt }];

    for (const media of attachedMedia) {
      parts.push({
        inlineData: {
          mimeType: media.mimeType,
          data: media.base64,
        },
      });
    }

    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(cfg.geminiModel)}:generateContent?key=${encodeURIComponent(cfg.geminiApiKey)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [{ parts }],
          generationConfig: {
            responseMimeType: "application/json",
            temperature: 0.15,
          },
        }),
      }
    );
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(
        err?.error?.message || `Gemini API lỗi (${res.status}).`
      );
    }
    const data = await res.json();
    const text: string = data?.candidates?.[0]?.content?.parts?.[0]?.text || "";
    return parseJsonSafe(text);
  }

  if (cfg.provider === "openai") {
    const contentParts: Array<
      | { type: "text"; text: string }
      | { type: "image_url"; image_url: { url: string } }
    > = [{ type: "text", text: prompt }];

    for (const media of attachedMedia) {
      // OpenAI chat completions supports image_url (images & video thumbnails)
      if (media.mimeType.startsWith("image/")) {
        contentParts.push({
          type: "image_url",
          image_url: { url: `data:${media.mimeType};base64,${media.base64}` },
        });
      }
    }

    const res = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${cfg.openAiApiKey}`,
      },
      body: JSON.stringify({
        model: cfg.openAiModel,
        temperature: 0.15,
        response_format: { type: "json_object" },
        messages: [{ role: "user", content: contentParts }],
      }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(
        err?.error?.message || `OpenAI API lỗi (${res.status}).`
      );
    }
    const data = await res.json();
    const text: string = data?.choices?.[0]?.message?.content || "";
    return parseJsonSafe(text);
  }

  if (cfg.provider === "ollama") {
    const res = await fetch(`${cfg.ollamaBaseUrl}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: cfg.ollamaModel,
        stream: false,
        format: "json",
        options: { temperature: 0.15 },
        messages: [{ role: "user", content: prompt }],
      }),
      signal: AbortSignal.timeout(45000),
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      throw new Error(
        `Ollama (${cfg.ollamaModel}) lỗi (${res.status}): ${errText || "Kiểm tra xem model đã được pull chưa."}`
      );
    }
    const data = (await res.json()) as { message?: { content?: string } };
    const text = data?.message?.content || "";
    return parseJsonSafe(text);
  }

  throw new AiNotConfiguredError("Chưa cấu hình AI provider.");
}

export const MAX_INLINE_MEDIA_BYTES = 18 * 1024 * 1024;
export const MAX_MEDIA_LOAD_CONCURRENCY = 3;

export async function loadMediaWithConcurrencyLimit(
  candidates: DriveItem[],
  loader: (file: DriveItem) => Promise<LoadedMediaForAi | null>,
  options: { concurrency?: number; maxTotalBytes?: number } = {}
): Promise<HydratedMediaPart[]> {
  if (candidates.length === 0) return [];
  const concurrency = Math.max(
    1,
    Math.min(options.concurrency ?? MAX_MEDIA_LOAD_CONCURRENCY, candidates.length)
  );
  const maxTotalBytes = options.maxTotalBytes ?? MAX_INLINE_MEDIA_BYTES;

  const loadedByIndex: Array<LoadedMediaForAi | null> = new Array(
    candidates.length
  ).fill(null);

  let nextIndex = 0;
  async function worker() {
    while (true) {
      const idx = nextIndex++;
      if (idx >= candidates.length) break;
      try {
        loadedByIndex[idx] = await loader(candidates[idx]);
      } catch {
        loadedByIndex[idx] = null;
      }
    }
  }

  await Promise.all(Array.from({ length: concurrency }, () => worker()));

  let totalInlineBytes = 0;
  const attachedMedia: HydratedMediaPart[] = [];

  for (let i = 0; i < candidates.length; i++) {
    const f = candidates[i];
    const loaded = loadedByIndex[i];
    if (!loaded) continue;

    const approxBytes = Math.floor((loaded.base64.length * 3) / 4);
    if (totalInlineBytes + approxBytes > maxTotalBytes) continue;
    totalInlineBytes += approxBytes;

    const explicitKind = (loaded as LoadedMediaForAi).kind;
    const inferredKind: HydratedMediaPart["kind"] =
      explicitKind ??
      (loaded.mimeType.startsWith("video/")
        ? "video"
        : loaded.mimeType === "application/pdf"
          ? "pdf"
          : "image");

    attachedMedia.push({
      fileId: f.id,
      fileName: f.name,
      mimeType: loaded.mimeType,
      base64: loaded.base64,
      kind: inferredKind,
    });
  }

  return attachedMedia;
}

export async function runRealAiSearch(
  query: string,
  files: DriveItem[],
  options: RunAiSearchOptions = {}
): Promise<AiSearchResponse> {
  const cfg = await getResolvedAiConfig(options.userEmail);
  const isConfigured =
    (cfg.provider === "gemini" && Boolean(cfg.geminiApiKey)) ||
    (cfg.provider === "openai" && Boolean(cfg.openAiApiKey)) ||
    (cfg.provider === "ollama" && Boolean(cfg.ollamaBaseUrl && cfg.ollamaModel));

  if (!isConfigured) {
    throw new AiNotConfiguredError(
      "Chưa kết nối AI Provider. Hãy mở Cài đặt AI để chọn Gemini API, OpenAI API hoặc Ollama chạy local."
    );
  }

  const trimmed = query.trim();
  const history = options.history || [];
  const contextIdSet = new Set(options.contextFileIds || []);
  const activeModel =
    cfg.provider === "gemini"
      ? cfg.geminiModel
      : cfg.provider === "openai"
        ? cfg.openAiModel
        : cfg.ollamaModel;

  // If the user is asking to retry / re-check after uploading a new file (e.g. "thử lại đi, tôi vừa thêm đấy"),
  // inherit the immediately preceding user query's topic/constraints and prioritize newest files!
  const isRetryAfterUpload =
    /(?:thử lại|thu lai|tìm lại|tim lai|kiểm tra lại|kiem tra lai|xem lại|xem lai|vừa thêm|vua them|vừa tải|vua tai|mới thêm|moi them|mới up|moi up|try again|recheck)/i.test(
      trimmed
    );
  const lastHistoryQuery =
    history.length > 0 ? history[history.length - 1].query : "";
  const effectiveSearchQuery =
    isRetryAfterUpload && lastHistoryQuery
      ? `${lastHistoryQuery} (${trimmed})`
      : trimmed;

  const constraints = extractQueryConstraints(effectiveSearchQuery);
  if (isRetryAfterUpload && !constraints.sortPreference) {
    constraints.sortPreference = "newest";
  }
  const includeTrash = /thùng rác|thung rac|đã xóa|da xoa|trash/i.test(
    effectiveSearchQuery
  );

  // Stage 1: Real Vector Embeddings + Cosine Similarity (Supabase pgvector HNSW when available)
  const { ranked, usedEmbeddings, usedPgVector, degraded, cachedExcerpts } =
    await rankByVectorSimilarity(effectiveSearchQuery, files, cfg, {
      userEmail: options.userEmail,
      includeTrash,
    });

  // Build smart priority pool across ALL scanned files when user asks for specific type / sort / count
  const byId = new Map(ranked.map((r) => [r.file.id, r]));
  let priorityEntries: Array<{ file: DriveItem; similarity: number }> = [];

  if (constraints.typeMatcher || constraints.sortPreference) {
    let pool = constraints.typeMatcher
      ? ranked.filter((r) => constraints.typeMatcher!(r.file))
      : ranked.filter((r) => !r.file.isFolder);

    if (constraints.sortPreference === "size_desc") {
      pool = [...pool].sort((a, b) => b.file.size - a.file.size);
    } else if (constraints.sortPreference === "size_asc") {
      pool = [...pool].sort((a, b) => a.file.size - b.file.size);
    } else if (constraints.sortPreference === "newest") {
      pool = [...pool].sort(
        (a, b) =>
          new Date(b.file.modifiedTime).getTime() -
          new Date(a.file.modifiedTime).getTime()
      );
    } else if (constraints.sortPreference === "oldest") {
      pool = [...pool].sort(
        (a, b) =>
          new Date(a.file.modifiedTime).getTime() -
          new Date(b.file.modifiedTime).getTime()
      );
    }
    priorityEntries = pool;
  }

  // Pin previous-turn context files, then priority pool, then semantic ranked files
  const candidateLimit = constraints.requestedCount
    ? Math.min(120, Math.max(60, constraints.requestedCount + 20))
    : constraints.wantsAll
      ? 100
      : 50;

  const seenIds = new Set<string>();
  const mergedCandidates: Array<{ file: DriveItem; similarity: number }> = [];
  const pushUnique = (list: Array<{ file: DriveItem; similarity: number }>) => {
    for (const entry of list) {
      if (mergedCandidates.length >= candidateLimit) break;
      if (seenIds.has(entry.file.id)) continue;
      seenIds.add(entry.file.id);
      mergedCandidates.push(entry);
    }
  };

  const contextRanked = ranked.filter((r) => contextIdSet.has(r.file.id));
  pushUnique(contextRanked);
  pushUnique(priorityEntries);
  pushUnique(ranked);

  // Hydrate real content (text/code/Docs) & multimodal media for context files (or top relevant files)
  const filesToInspect =
    contextRanked.length > 0
      ? contextRanked.slice(0, 10).map((c) => c.file)
      : mergedCandidates.slice(0, 8).map((c) => c.file);

  const hydratedTextMap = new Map<string, string>(cachedExcerpts);
  const attachedMedia: HydratedMediaPart[] = [];
  const embedModelKey = getEmbedModelKey(cfg);

  if (options.contentLoader) {
    await Promise.all(
      filesToInspect.map(async (f) => {
        if (hydratedTextMap.has(f.id)) return;
        const text = await options.contentLoader!(f);
        if (text) {
          hydratedTextMap.set(f.id, text);
          if (usedPgVector && options.userEmail) {
            supabaseStore
              .updateContentExcerpt(options.userEmail, embedModelKey, f.id, text)
              .catch(() => {});
          }
        }
      })
    );
  }

  const supportsMultimodal =
    cfg.provider === "gemini" || cfg.provider === "openai";
  const loader = options.mediaLoader || options.imageLoader;
  if (supportsMultimodal && loader) {
    const mediaCandidates = filesToInspect
      .filter((f) => {
        const m = f.mimeType.toLowerCase();
        if (cfg.provider === "gemini") {
          return (
            m.startsWith("image/") ||
            m.startsWith("video/") ||
            m === "application/pdf"
          );
        }
        return m.startsWith("image/") || m.startsWith("video/");
      })
      .slice(0, 6);

    const loadedMedia = await loadMediaWithConcurrencyLimit(
      mediaCandidates,
      loader,
      {
        concurrency: MAX_MEDIA_LOAD_CONCURRENCY,
        maxTotalBytes: MAX_INLINE_MEDIA_BYTES,
      }
    );
    attachedMedia.push(...loadedMedia);
  }

  // Stage 2: Real LLM Reasoning + Multimodal RAG
  const prompt = buildRagPrompt(
    trimmed,
    mergedCandidates.map((c) => ({
      ...c,
      isContextFile: contextIdSet.has(c.file.id),
      hydratedText: hydratedTextMap.get(c.file.id) || null,
    })),
    usedEmbeddings,
    history,
    attachedMedia,
    constraints
  );

  const llmResult = await callLlm(prompt, cfg, attachedMedia);

  const seenMatchIds = new Set<string>();
  let items: AiSearchMatch[] = (llmResult.matches || [])
    .map((m): AiSearchMatch | null => {
      if (seenMatchIds.has(m.id)) return null;
      const entry = byId.get(m.id);
      if (!entry) return null;
      seenMatchIds.add(m.id);
      return {
        ...entry.file,
        relevanceScore: Math.min(
          99,
          Math.max(40, Math.round(Number(m.relevanceScore) || 80))
        ),
        ...(usedEmbeddings
          ? { vectorSimilarity: Math.round(entry.similarity * 100) }
          : {}),
        matchReason: m.matchReason || "Phù hợp ngữ nghĩa với truy vấn",
      };
    })
    .filter((x): x is AiSearchMatch => x !== null);

  // Enforce exact requestedCount if the user explicitly asked for N files
  if (constraints.requestedCount) {
    if (items.length > constraints.requestedCount) {
      items = items.slice(0, constraints.requestedCount);
    } else if (
      items.length < constraints.requestedCount &&
      priorityEntries.length > 0
    ) {
      for (const entry of priorityEntries) {
        if (items.length >= constraints.requestedCount) break;
        if (seenMatchIds.has(entry.file.id)) continue;
        seenMatchIds.add(entry.file.id);
        items.push({
          ...entry.file,
          relevanceScore: 80,
          ...(usedEmbeddings
            ? { vectorSimilarity: Math.round(entry.similarity * 100) }
            : {}),
          matchReason: constraints.typeLabel
            ? `Tệp ${constraints.typeLabel} phù hợp tiêu chí`
            : "Phù hợp tiêu chí sắp xếp",
        });
      }
    }
  }

  return {
    query: trimmed,
    answer: llmResult.answer?.trim() || undefined,
    interpretedIntent: llmResult.interpretedIntent || trimmed,
    explanation:
      llmResult.explanation ||
      `Tìm thấy ${items.length} tệp phù hợp nhất từ kho dữ liệu của bạn.`,
    provider: cfg.provider,
    model: activeModel,
    usedEmbeddings,
    usedPgVector,
    ...(degraded ? { degraded: true } : {}),
    totalScanned: files.length,
    items,
  };
}
