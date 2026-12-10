import type { DriveItem } from "@/types/drive";

export const EMBED_DIMENSIONS = 1024;
export const RRF_K = 60;
export const RRF_RERANK_TOP_N = 40;
/**
 * Minimum Voyage cross-encoder relevance_score to keep a reranked result.
 * Calibrated on `src/lib/__tests__/fixtures/search-eval.json` (40 Vietnamese queries)
 * and live Voyage rerank-3 / rerank-3-lite benchmarks (~0.27-0.30 noise ceiling vs 0.60+ true matches).
 */
export const RERANK_MIN_RELEVANCE_SCORE = 0.3;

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

export interface LlmRagOutput {
  answer?: string;
  interpretedIntent?: string;
  explanation?: string;
  matches?: Array<{
    id: string;
    relevanceScore: number;
    matchReason: string;
  }>;
}

export interface HydratedMediaPart {
  fileId: string;
  fileName: string;
  mimeType: string;
  base64: string;
  kind: "image" | "gif-storyboard" | "video" | "video-thumbnail" | "pdf";
}

export interface QueryConstraints {
  requestedCount?: number;
  wantsAll: boolean;
  sortPreference?: "size_desc" | "size_asc" | "newest" | "oldest";
  typeMatcher?: (item: DriveItem) => boolean;
  typeLabel?: string;
}

export function parseJsonSafe(rawText: string): LlmRagOutput {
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
