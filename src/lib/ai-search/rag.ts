import { getResolvedAiConfig, type ResolvedAiConfig } from "@/lib/ai-config";
import { supabaseStore } from "@/lib/supabase-store";
import type {
  AiSearchMatch,
  AiSearchResponse,
  DriveItem,
} from "@/types/drive";
import {
  AiNotConfiguredError,
  parseJsonSafe,
  RERANK_MIN_RELEVANCE_SCORE,
  RRF_K,
  RRF_RERANK_TOP_N,
  type AiConversationTurnInput,
  type HydratedMediaPart,
  type LlmRagOutput,
  type LoadedMediaForAi,
  type QueryConstraints,
  type RunAiSearchOptions,
} from "./types";
import {
  analyzeQuery,
  buildRerankDocumentText,
  computeLexicalScore,
  extractQueryConstraints,
  fileTypeToMimePrefix,
  rrfFuse,
} from "./ranking";
import { getEmbedModelKey, rankByVectorSimilarity } from "./embeddings";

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

