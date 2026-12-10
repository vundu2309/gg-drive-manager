import { getResolvedAiConfig, type ResolvedAiConfig } from "@/lib/ai-config";
import type { DriveItem } from "@/types/drive";
import {
  parseJsonSafe,
  RRF_K,
  type AiConversationTurnInput,
  type QueryConstraints,
} from "./types";
import {
  buildFileDocumentText,
  formatParentPathForSearch,
  getVietnameseFileTypeLabel,
  splitIdentifierTokens,
} from "./chunking";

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

export function normalizeSearchText(input: string): string {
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

export function computeLexicalScore(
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

export function fileTypeToMimePrefix(
  fileType?: "all" | "image" | "video" | "pdf" | "doc" | "spreadsheet" | "archive" | "folder"
): string | null {
  if (!fileType || fileType === "all") return null;
  if (fileType === "image") return "image/";
  if (fileType === "video") return "video/";
  if (fileType === "pdf") return "application/pdf";
  if (fileType === "folder") return "application/vnd.google-apps.folder";
  return null;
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
