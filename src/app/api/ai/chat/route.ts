// Access policy: requires an authenticated, active user (401 unauthenticated, 403 disabled).
// Each user searches, inspects, and updates descriptions strictly within their own personal Google Drive.
import { NextRequest, NextResponse } from "next/server";
import {
  convertToModelMessages,
  createUIMessageStreamResponse,
  isStepCount,
  smoothStream,
  streamText,
  tool,
  type UIMessage,
} from "ai";
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { createOpenAI } from "@ai-sdk/openai";
import { z } from "zod";
import { getResolvedAiConfig } from "@/lib/ai-config";
import { getUserHistoryKey, requireUser } from "@/lib/auth";
import { driveService } from "@/lib/drive-service";
import { supabaseStore } from "@/lib/supabase-store";
import {
  analyzeAndIndexMediaBatch,
  inspectSingleFileForAgent,
  searchDriveForAgent,
  updateFileDescriptionForAgent,
} from "@/lib/ai-search";
import type { AiSearchMatch, ChatReplyTarget, DriveItem } from "@/types/drive";

export const maxDuration = 60;

const ollamaToolSupportCache = new Map<string, boolean>();

async function checkOllamaSupportsTools(
  baseUrl: string,
  modelName: string
): Promise<boolean> {
  const cacheKey = `${baseUrl}::${modelName}`;
  if (ollamaToolSupportCache.has(cacheKey)) {
    return ollamaToolSupportCache.get(cacheKey)!;
  }
  try {
    const res = await fetch(`${baseUrl}/api/show`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "ngrok-skip-browser-warning": "true",
      },
      body: JSON.stringify({ name: modelName }),
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) return false;
    const data = (await res.json()) as { capabilities?: string[] };
    const supports =
      Array.isArray(data.capabilities) && data.capabilities.includes("tools");
    ollamaToolSupportCache.set(cacheKey, supports);
    return supports;
  } catch {
    return false;
  }
}

function extractLastUserText(messages: UIMessage[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i];
    if (msg.role === "user") {
      const textParts = (msg.parts || [])
        .filter((p): p is { type: "text"; text: string } => p.type === "text")
        .map((p) => p.text);
      if (textParts.length > 0) return textParts.join("\n").trim();
    }
  }
  return "";
}

function sanitizeMessagesForModel(messages: UIMessage[]): UIMessage[] {
  return messages.map((msg) => {
    if (msg.role !== "assistant" || !Array.isArray(msg.parts)) return msg;
    const cleanedParts: UIMessage["parts"] = [];
    for (const part of msg.parts) {
      // Strip reasoning parts from replayed history so Gemini 3 doesn't require thoughtSignature on previous turns
      if (part.type === "reasoning") {
        continue;
      }
      // Drop synthetic hydrated history tool parts (no Gemini 3 thoughtSignature, and avoids small LLMs mimicking raw metadata tags)
      const maybeTool = part as {
        type?: string;
        toolCallId?: string;
      };
      if (
        typeof maybeTool.toolCallId === "string" &&
        maybeTool.toolCallId.endsWith("-tool")
      ) {
        continue;
      }
      cleanedParts.push(part);
    }
    return { ...msg, parts: cleanedParts };
  });
}

function normalizeFileType(
  raw?: string
): "all" | "image" | "video" | "pdf" | "doc" | "spreadsheet" | "archive" | "folder" {
  const v = (raw || "all").toLowerCase().trim();
  if (["image", "images", "photo", "photos", "img", "png", "jpg", "jpeg", "ảnh"].includes(v))
    return "image";
  if (["video", "videos", "mp4", "clip", "mov", "webm"].includes(v)) return "video";
  if (["pdf"].includes(v)) return "pdf";
  if (["doc", "docs", "document", "documents", "text", "markdown", "word"].includes(v))
    return "doc";
  if (["spreadsheet", "sheet", "excel", "xlsx", "csv"].includes(v))
    return "spreadsheet";
  if (["archive", "zip", "rar", "7z", "compressed"].includes(v))
    return "archive";
  if (["folder", "folders", "dir", "directory"].includes(v)) return "folder";
  return "all";
}

function normalizeSortBy(
  raw?: string
): "relevance" | "newest" | "oldest" | "largest" | "smallest" {
  const v = (raw || "relevance").toLowerCase().trim();
  if (["newest", "recent", "latest", "date_desc"].includes(v)) return "newest";
  if (["oldest", "date_asc"].includes(v)) return "oldest";
  if (["largest", "biggest", "size_desc", "heaviest"].includes(v))
    return "largest";
  if (["smallest", "lightest", "size_asc"].includes(v)) return "smallest";
  return "relevance";
}

function extractReplyTargets(
  bodyReplyContext: unknown,
  messages: UIMessage[]
): ChatReplyTarget[] {
  const candidates = Array.isArray(bodyReplyContext)
    ? bodyReplyContext
    : (() => {
        for (let i = messages.length - 1; i >= 0; i--) {
          if (messages[i].role === "user") {
            const meta = messages[i].metadata as
              | { replyTargets?: unknown }
              | undefined;
            if (Array.isArray(meta?.replyTargets)) return meta.replyTargets;
            break;
          }
        }
        return [];
      })();

  const valid: ChatReplyTarget[] = [];
  for (const item of candidates) {
    if (!item || typeof item !== "object") continue;
    const obj = item as Record<string, unknown>;
    if (
      obj.kind === "message" &&
      typeof obj.messageId === "string" &&
      typeof obj.excerpt === "string" &&
      (obj.role === "user" || obj.role === "assistant")
    ) {
      valid.push({
        kind: "message",
        messageId: obj.messageId,
        role: obj.role,
        excerpt: obj.excerpt.slice(0, 400),
      });
    } else if (
      obj.kind === "file" &&
      typeof obj.fileId === "string" &&
      typeof obj.fileName === "string"
    ) {
      valid.push({
        kind: "file",
        fileId: obj.fileId,
        fileName: obj.fileName,
        mimeType:
          typeof obj.mimeType === "string"
            ? obj.mimeType
            : "application/octet-stream",
        isFolder: Boolean(obj.isFolder),
        size: typeof obj.size === "number" ? obj.size : undefined,
        cachedExcerpt:
          typeof obj.cachedExcerpt === "string"
            ? obj.cachedExcerpt.slice(0, 600)
            : undefined,
      });
    }
  }
  return valid.slice(0, 5);
}

export async function POST(request: NextRequest) {
  try {
    const auth = await requireUser();
    if (!auth.ok) {
      return NextResponse.json({ error: auth.error }, { status: auth.status });
    }
    const sessionUser = auth.user;

    const body = (await request.json()) as {
      messages?: UIMessage[];
      replyContext?: ChatReplyTarget[];
    };
    const uiMessages = Array.isArray(body.messages) ? body.messages : [];
    const replyTargets = extractReplyTargets(body.replyContext, uiMessages);
    const repliedMessage = replyTargets.find(
      (t): t is Extract<ChatReplyTarget, { kind: "message" }> =>
        t.kind === "message"
    );
    const repliedFiles = replyTargets.filter(
      (t): t is Extract<ChatReplyTarget, { kind: "file" }> => t.kind === "file"
    );

    if (uiMessages.length === 0) {
      return NextResponse.json(
        { error: "Thiếu nội dung tin nhắn." },
        { status: 400 }
      );
    }

    const historyKey = getUserHistoryKey(sessionUser);
    const userEmail = historyKey;
    const cfg = await getResolvedAiConfig(userEmail);

    const isConfigured =
      (cfg.provider === "gemini" && Boolean(cfg.geminiApiKey)) ||
      (cfg.provider === "openai" && Boolean(cfg.openAiApiKey)) ||
      (cfg.provider === "ollama" && Boolean(cfg.ollamaBaseUrl && cfg.ollamaModel));

    if (!isConfigured) {
      return NextResponse.json(
        {
          code: "AI_NOT_CONFIGURED",
          error:
            "Chưa kết nối AI Provider. Hãy mở Cài đặt AI để chọn Gemini API, OpenAI API hoặc Ollama.",
        },
        { status: 400 }
      );
    }

    // Build provider model instance
    let model;
    let activeModelName: string;
    if (cfg.provider === "gemini") {
      const google = createGoogleGenerativeAI({ apiKey: cfg.geminiApiKey });
      model = google(cfg.geminiModel);
      activeModelName = cfg.geminiModel;
    } else if (cfg.provider === "openai") {
      const isCustomBase =
        cfg.openAiBaseUrl && cfg.openAiBaseUrl !== "https://api.openai.com/v1";
      const openai = createOpenAI({
        apiKey: cfg.openAiApiKey,
        ...(isCustomBase
          ? {
              baseURL: cfg.openAiBaseUrl,
              headers: { "ngrok-skip-browser-warning": "true" },
            }
          : {}),
      });
      model = isCustomBase
        ? openai.chat(cfg.openAiModel)
        : openai(cfg.openAiModel);
      activeModelName = cfg.openAiModel;
    } else {
      const ollama = createOpenAI({
        baseURL: `${cfg.ollamaBaseUrl}/v1`,
        apiKey: "ollama",
        headers: { "ngrok-skip-browser-warning": "true" },
      });
      model = ollama.chat(cfg.ollamaModel);
      activeModelName = cfg.ollamaModel;
    }

    // Local models (Ollama and custom OpenAI-compatible servers like llama-server / JoyCaption / LM Studio)
    // are unreliable at native JSON tool calling and often print tool names as plain text.
    // Always use deterministic server-side RAG + direct inspection for them so every turn gets real Drive data!
    const isCustomOpenAiEndpoint =
      cfg.provider === "openai" &&
      Boolean(cfg.openAiBaseUrl && !/api\.openai\.com/i.test(cfg.openAiBaseUrl));
    const supportsToolCalling =
      cfg.provider !== "ollama" && !isCustomOpenAiEndpoint;

    // Lazily cached Drive file list for this single agent request
    let cachedDriveFiles: DriveItem[] | null = null;
    async function getDriveFiles(includeTrash = false): Promise<DriveItem[]> {
      if (!cachedDriveFiles || includeTrash) {
        const list = await driveService.getSearchableFiles(includeTrash);
        if (!includeTrash) cachedDriveFiles = list;
        return list;
      }
      return cachedDriveFiles;
    }

    // Track files surfaced by tools so we can persist only AI-verified matches into Supabase history
    let lastToolMatches: AiSearchMatch[] = [];
    let hadInspectTool = false;
    let lastTotalScanned = 0;
    let lastUsedEmbeddings = false;
    let lastUsedPgVector = false;

    const modelMessages = await convertToModelMessages(
      sanitizeMessagesForModel(uiMessages)
    );

    const replyPromptParts: string[] = [];
    if (repliedMessage) {
      replyPromptParts.push(
        `[TIN NHẮN ĐƯỢC NGƯỜI DÙNG TRẢ LỜI TRỰC TIẾP]\n- Vai trò: ${repliedMessage.role === "assistant" ? "AI" : "Người dùng"}\n- Nội dung trích dẫn: "${repliedMessage.excerpt}"\nHãy bám trực tiếp vào nội dung tin nhắn này khi trả lời.`
      );
    }
    if (repliedFiles.length > 0) {
      const replyExcerptCap = repliedFiles.length <= 3 ? 1500 : 400;
      replyPromptParts.push(
        `[TỆP ĐƯỢC NGƯỜI DÙNG CHỌN TRẢ LỜI TRỰC TIẾP]\n${repliedFiles
          .map(
            (f) =>
              `- Tên: ${f.fileName} (fileId: ${f.fileId}, loại: ${f.mimeType})${
                f.cachedExcerpt ? ` — Mô tả hiện có: ${f.cachedExcerpt.slice(0, replyExcerptCap)}` : ""
              }`
          )
          .join("\n")}\nHãy tập trung trực tiếp vào các tệp trên (nếu cần đọc/cập nhật mô tả thì dùng đúng fileId này).`
      );
    }
    const replyPromptBlock =
      replyPromptParts.length > 0 ? `\n\n${replyPromptParts.join("\n\n")}` : "";

    // For Ollama vision/chat models without native tool calling (e.g. qwen2.5vl:7b),
    // automatically retrieve Drive context / inspect mentioned files server-side and inject into system prompt!
    let preFetchedContextBlock = "";
    if (!supportsToolCalling) {
      const userQuery = extractLastUserText(uiMessages);
      const isGreeting =
        replyTargets.length === 0 &&
        /^(hi|hello|hey|chào|xin chào|chao|chao xin|alo|test)\b[\s!?.]*$/i.test(
          userQuery.trim()
        );
      if (userQuery && !isGreeting) {
        try {
          const allFiles = await getDriveFiles(false);
          const lowerQ = userQuery.toLowerCase();

          // Highest priority: explicit file(s) selected via Reply UI
          const resolvedRepliedFiles = repliedFiles
            .map(
              (rf) =>
                allFiles.find((f) => f.id === rf.fileId) ||
                allFiles.find(
                  (f) => f.name.toLowerCase() === rf.fileName.toLowerCase()
                )
            )
            .filter((f): f is DriveItem => Boolean(f));

          // Check if user explicitly named a file in this turn (e.g., Uo9ALT-l.mp4)
          const mentionedFile = allFiles.find(
            (f) => !f.isFolder && f.name.length >= 4 && lowerQ.includes(f.name.toLowerCase())
          );

          // Check if user wants to UPDATE/CORRECT a file's stored description
          // Supports explicit ("sửa mô tả <file> thành ...") and clear follow-up corrections ("sai rồi, đó là con mèo")
          // NEVER trigger on questions (e.g. "video trên là gì?", "ảnh đó là cái gì?")
          const isQuestionTurn =
            /[?？]\s*$/.test(userQuery.trim()) ||
            /\b(?:là gì|cái gì|như thế nào|ra sao|có nội dung gì|nói về gì|có phải)\b/i.test(
              userQuery
            );
          const explicitUpdateMatch = !isQuestionTurn
            ? userQuery.match(
                /(?:sửa|chỉnh sửa|cập nhật|đổi|đặt lại|ghi nhận lại)\s+(?:mô tả|nội dung)[^:]*?(?:thành|là|:)\s*(.+)$/i
              )
            : null;
          const naturalCorrectionMatch =
            !isQuestionTurn && !explicitUpdateMatch
              ? userQuery.match(
                  /(?:(?:sai rồi|nhầm rồi|không đúng|ko đúng|không phải[^,.:]*|ko phải[^,.:]*)[,.:;\s-]*(?:(?:đây|đó|nó|ảnh này|ảnh đó|ảnh trên|video này|video đó|video trên|tệp này|tệp đó|thực ra|thực tế)\s+)?(?:là\s+)?|(?:ảnh trên|ảnh đó|ảnh này|hình trên|hình đó|hình này|video trên|video đó|video này|tệp trên|tệp đó|tệp này)\s+(?:thực ra\s+|thực tế\s+)?là\s+)(.+)$/i
                )
              : null;
          const rawCorrectionDesc = (
            explicitUpdateMatch?.[1] || naturalCorrectionMatch?.[1] || ""
          )
            .trim()
            .replace(/^["'“”]+|["'“”]+$/g, "");
          const correctionDesc =
            rawCorrectionDesc.length >= 3 &&
            !/^(?:gì|cái gì|ai|đâu|sao|nào)\b/i.test(rawCorrectionDesc)
              ? rawCorrectionDesc
              : "";

          const isVisualFollowUp =
            !correctionDesc &&
            /(?:trong ảnh|trong hình|trong video|ảnh đó|ảnh này|ảnh trên|video đó|video này|video trên|chi tiết|kỹ hơn|rõ hơn|cụ thể|hành động gì|đang làm gì|làm gì|mặc gì|biểu cảm|tư thế|nhìn kỹ|soi kỹ)/i.test(
              userQuery
            );

          // If user replied to multiple files (e.g. compare 2+ files), inspect all of them directly
          if (resolvedRepliedFiles.length > 1) {
            const wantsDetailed =
              isVisualFollowUp ||
              /chi tiết|kỹ hơn|rõ hơn|cụ thể hơn|so sánh|phân tích|quét lại|xem lại|detail/i.test(
                userQuery
              );
            hadInspectTool = true;
            const inspectedList = await Promise.all(
              resolvedRepliedFiles.slice(0, 4).map(async (file) => ({
                file,
                inspected: await inspectSingleFileForAgent({
                  file,
                  userEmail,
                  question: userQuery,
                  detailed: wantsDetailed,
                  contentLoader: (item) => driveService.readFileContentForAi(item),
                  mediaLoader: (item) =>
                    driveService.readMediaForAi(item, {
                      preferVideoThumbnail: true,
                    }),
                }),
              }))
            );
            lastTotalScanned = allFiles.length;
            lastToolMatches = inspectedList.map(({ file, inspected }) => ({
              ...file,
              relevanceScore: 98,
              matchReason: inspected.content.slice(0, 120),
            }));
            preFetchedContextBlock = `\n\n[Dữ liệu ${inspectedList.length} tệp người dùng đang trả lời trực tiếp]\n${inspectedList
              .map(
                ({ file, inspected }, idx) =>
                  `${idx + 1}. ${file.name} (${file.mimeType}, ${(file.size / (1024 * 1024)).toFixed(2)} MB)\n   Nội dung (${inspected.source}): ${inspected.content}`
              )
              .join("\n")}`;
          } else {
          // If user gave a natural correction or visual follow-up without repeating the filename,
          // resolve the target file from Reply UI first, then mentionedFile, then repliedMessage/recent turns
          let targetFileForAction: DriveItem | undefined =
            resolvedRepliedFiles[0] || mentionedFile;
          if (!targetFileForAction && repliedMessage) {
            const repliedLower = repliedMessage.excerpt.toLowerCase();
            targetFileForAction = allFiles.find(
              (f) => !f.isFolder && f.name.length >= 4 && repliedLower.includes(f.name.toLowerCase())
            );
          }
          if (!targetFileForAction && (correctionDesc || isVisualFollowUp)) {
            const recentText = uiMessages
              .slice(-6, -1)
              .reverse()
              .map((m) =>
                (m.parts || [])
                  .filter((p): p is { type: "text"; text: string } => p.type === "text")
                  .map((p) => p.text)
                  .join(" ")
              )
              .join("\n")
              .toLowerCase();
            targetFileForAction = allFiles.find(
              (f) => !f.isFolder && f.name.length >= 4 && recentText.includes(f.name.toLowerCase())
            );
          }

          if (targetFileForAction) {
            if (correctionDesc) {
              const updated = await updateFileDescriptionForAgent({
                file: targetFileForAction,
                userEmail,
                description: correctionDesc,
              });
              lastTotalScanned = allFiles.length;
              lastToolMatches = [
                {
                  ...targetFileForAction,
                  relevanceScore: 100,
                  matchReason: correctionDesc.slice(0, 120),
                },
              ];
              preFetchedContextBlock = updated.ok
                ? `\n\n[Đã cập nhật & lưu vĩnh viễn vào Supabase mô tả mới cho tệp "${targetFileForAction.name}" thành: "${correctionDesc}". Hãy xác nhận ngắn gọn cho người dùng rằng đã sửa và lưu lại.]`
                : `\n\n[Không thể cập nhật mô tả cho tệp "${targetFileForAction.name}": ${updated.error}]`;
            } else {
              const wantsDetailed =
                isVisualFollowUp ||
                /chi tiết|kỹ hơn|rõ hơn|cụ thể hơn|phân tích sâu|quét lại|xem lại|detail/i.test(
                  userQuery
                );
              hadInspectTool = true;
              const inspected = await inspectSingleFileForAgent({
                file: targetFileForAction,
                userEmail,
                question: userQuery,
                detailed: wantsDetailed,
                contentLoader: (item) => driveService.readFileContentForAi(item),
                mediaLoader: (item) =>
                  driveService.readMediaForAi(item, {
                    preferVideoThumbnail: true,
                  }),
              });
              lastTotalScanned = allFiles.length;
              lastToolMatches = [
                {
                  ...targetFileForAction,
                  relevanceScore: 98,
                  matchReason: inspected.content.slice(0, 120),
                },
              ];
              preFetchedContextBlock = `\n\n[Dữ liệu tệp đã kiểm tra trực tiếp cho câu hỏi này]\n- Tên tệp: ${targetFileForAction.name} (${targetFileForAction.mimeType}, ${(targetFileForAction.size / (1024 * 1024)).toFixed(2)} MB)\n- Nội dung phân tích (${inspected.source}): ${inspected.content}`;
            }
          } else {
            // For short follow-ups ("có ảnh nào gần giống không?"), merge with previous user turn for better search recall
            const userTexts = uiMessages
              .filter((m) => m.role === "user")
              .map((m) =>
                (m.parts || [])
                  .filter((p): p is { type: "text"; text: string } => p.type === "text")
                  .map((p) => p.text)
                  .join(" ")
                  .trim()
              )
              .filter(Boolean);
            const prevUserQ =
              userTexts.length >= 2 ? userTexts[userTexts.length - 2] : "";
            const effectiveQuery =
              prevUserQ &&
              /gần giống|tương tự|còn nữa|thử lại|khác không|nữa không/i.test(userQuery)
                ? `${prevUserQ} ${userQuery}`
                : userQuery;

            const wantsImage = /ảnh|hình|meme|photo|image|png|jpg/i.test(effectiveQuery);
            const wantsVideo = /video|clip|mp4|phim/i.test(effectiveQuery);
            const inferredType =
              wantsImage && !wantsVideo
                ? "image"
                : wantsVideo && !wantsImage
                  ? "video"
                  : "all";

            // Infer deterministic sort order (when user contrasts e.g. "mới nhất ... cần cũ nhất", pick the last mentioned sort)
            const sortSignals: Array<{
              sort: "oldest" | "newest" | "largest" | "smallest";
              idx: number;
            }> = [];
            const findLastMatch = (re: RegExp) => {
              let last = -1;
              for (const m of userQuery.matchAll(re)) {
                if (typeof m.index === "number") last = m.index;
              }
              return last;
            };
            const oldestIdx = findLastMatch(/cũ nhất|lâu nhất|sớm nhất|đầu tiên|oldest|earliest/gi);
            const newestIdx = findLastMatch(/mới nhất|gần nhất|gần đây|mới thêm|vừa thêm|vừa tải|mới tải|mới up|vừa up|newest|latest|recent/gi);
            const largestIdx = findLastMatch(/nặng nhất|lớn nhất|to nhất|largest|biggest/gi);
            const smallestIdx = findLastMatch(/nhẹ nhất|nhỏ nhất|bé nhất|smallest|lightest/gi);
            if (oldestIdx >= 0) sortSignals.push({ sort: "oldest", idx: oldestIdx });
            if (newestIdx >= 0) sortSignals.push({ sort: "newest", idx: newestIdx });
            if (largestIdx >= 0) sortSignals.push({ sort: "largest", idx: largestIdx });
            if (smallestIdx >= 0) sortSignals.push({ sort: "smallest", idx: smallestIdx });
            sortSignals.sort((a, b) => b.idx - a.idx);
            const inferredSort = (sortSignals[0]?.sort ?? "relevance") as
              | "relevance"
              | "oldest"
              | "newest"
              | "largest"
              | "smallest";

            const countMatch = userQuery.match(
              /\b(\d{1,2})\s*(?:ảnh|hình|video|clip|tệp|file|mục|cái)\b/i
            );
            const inferredLimit = countMatch
              ? Math.max(1, Math.min(20, parseInt(countMatch[1], 10)))
              : inferredSort !== "relevance" && /\b(?:ảnh|video|tệp|file)\s+(?:mới nhất|gần nhất|cũ nhất|nặng nhất|nhẹ nhất)\b/i.test(userQuery)
                ? 1
                : 8;

            let searchRes = await searchDriveForAgent({
              query: effectiveQuery,
              files: allFiles,
              userEmail,
              fileType: inferredType,
              sortBy: inferredSort,
              limit: inferredLimit,
            });
            let fellBackFromTypeFilter = false;
            // If user asked for "hình ảnh ..." (image) and Drive has 0 matching images (e.g. content is in videos),
            // broaden to all media types so we don't miss matching videos
            if (searchRes.items.length === 0 && inferredType !== "all") {
              const broadRes = await searchDriveForAgent({
                query: effectiveQuery,
                files: allFiles,
                userEmail,
                fileType: "all",
                sortBy: inferredSort,
                limit: 8,
              });
              if (broadRes.items.length > 0) {
                searchRes = broadRes;
                fellBackFromTypeFilter = true;
              }
            }
            // On-the-fly visual verification for top uncaptioned image/video candidates using Ollama Vision (qwen2.5vl:7b)
            // so the LLM actually SEES the top matching images instead of saying "not found" blindly!
            const enrichedItems = [...searchRes.items];
            const uncaptionedVisuals = enrichedItems
              .filter(
                (f) =>
                  !f.isFolder &&
                  (f.mimeType.startsWith("image/") ||
                    f.mimeType.startsWith("video/")) &&
                  (!f.cachedExcerpt ||
                    f.cachedExcerpt.startsWith("[Voyage Multimodal"))
              )
              .slice(0, 3);

            for (const candidate of uncaptionedVisuals) {
              try {
                const inspected = await inspectSingleFileForAgent({
                  file: candidate,
                  userEmail,
                  question: effectiveQuery,
                  contentLoader: (item) => driveService.readFileContentForAi(item),
                  mediaLoader: (item) =>
                    driveService.readMediaForAi(item, {
                      preferVideoThumbnail: true,
                    }),
                });
                if (inspected.source !== "metadata-only" && inspected.content) {
                  candidate.cachedExcerpt = inspected.content;
                }
              } catch {
                // Skip if a single visual inspection fails
              }
            }

            lastTotalScanned = searchRes.totalScanned;
            lastUsedEmbeddings = searchRes.usedEmbeddings;
            lastUsedPgVector = searchRes.usedPgVector;
            lastToolMatches = enrichedItems.map((item) => ({
              ...item,
              relevanceScore: item.similarity ?? 80,
              matchReason: item.cachedExcerpt
                ? item.cachedExcerpt.slice(0, 120)
                : "Khớp ngữ nghĩa",
            }));
            if (enrichedItems.length > 0) {
              const sortNote =
                inferredSort === "oldest"
                  ? "sắp xếp từ CŨ NHẤT đến mới nhất"
                  : inferredSort === "newest"
                    ? "sắp xếp từ MỚI NHẤT đến cũ nhất"
                    : inferredSort === "largest"
                      ? "sắp xếp từ NẶNG NHẤT đến nhẹ nhất"
                      : inferredSort === "smallest"
                        ? "sắp xếp từ NHẸ NHẤT đến nặng nhất"
                        : "sắp xếp theo độ liên quan";
              const excerptCap = enrichedItems.length <= 3 ? 2000 : 400;
              const lines = enrichedItems.map((f, i) => {
                const hasRealCaption = Boolean(
                  f.cachedExcerpt &&
                    !f.cachedExcerpt.startsWith("[Voyage Multimodal")
                );
                const descPart = hasRealCaption
                  ? ` — Mô tả riêng của tệp này: ${f.cachedExcerpt!.slice(0, excerptCap)}`
                  : ` — Mô tả: (Chưa có mô tả nội dung — KHÔNG tự đoán hay lấy mô tả của tệp khác)`;
                const timeStr = f.modifiedTime.replace("T", " ").slice(0, 19);
                return `${i + 1}. ${f.name} (${f.isFolder ? "Thư mục" : f.mimeType}, ${(f.size / (1024 * 1024)).toFixed(2)} MB, thời gian: ${timeStr}, độ khớp: ${f.similarity ?? 0}%)${descPart}`;
              });
              const typeNote = fellBackFromTypeFilter
                ? ` — Lưu ý: Không tìm thấy tệp loại "${inferredType}", dưới đây là các tệp loại khác có nội dung khớp trong Google Drive`
                : "";
              const sortDirective =
                inferredSort !== "relevance"
                  ? " (Danh sách ĐÃ được hệ thống sắp xếp chính xác theo yêu cầu — tệp số 1 CHÍNH LÀ kết quả đúng nhất, hãy trả lời thẳng tên tệp đó và KHÔNG hỏi ngược lại người dùng cung cấp tên tệp!)"
                  : "";
              preFetchedContextBlock = `\n\n[Kết quả tìm kiếm từ Google Drive (tổng ${allFiles.length} tệp, ${sortNote}${typeNote})${sortDirective}]\n${lines.join("\n")}`;
            } else {
              preFetchedContextBlock = `\n\n[Kết quả tìm kiếm từ Google Drive (tổng ${allFiles.length} tệp): KHÔNG TÌM THẤY tệp nào khớp với yêu cầu này trong Google Drive của người dùng. Hãy thông báo rõ ràng rằng hiện không tìm thấy tệp phù hợp trong kho Drive, TUYỆT ĐỐI KHÔNG hướng dẫn tìm kiếm trên Google Images hay bất kỳ trang web bên ngoài nào.]`;
            }
          }
          }
        } catch {
          // Proceed with conversational answer even if pre-fetch fails
        }
      }
    }

    const providerOptions =
      cfg.provider === "gemini" && /gemini-(3|2\.5)/i.test(cfg.geminiModel)
        ? {
            google: {
              thinkingConfig: /gemini-3/i.test(cfg.geminiModel)
                ? { includeThoughts: true, thinkingLevel: "low" as const }
                : { includeThoughts: true, thinkingBudget: 2048 },
            },
          }
        : undefined;

    // For small local Ollama models (7B), trim long chat history and place retrieved Drive data
    // directly adjacent to the latest user message so the model doesn't copy-paste old turns across files!
    const effectiveModelMessages = (() => {
      if (supportsToolCalling) return modelMessages;
      const trimmedHistory =
        preFetchedContextBlock && modelMessages.length > 4
          ? modelMessages.slice(-4)
          : modelMessages;
      if (!preFetchedContextBlock && !replyPromptBlock) return trimmedHistory;

      const isFocusedFileQuery = hadInspectTool || lastToolMatches.length <= 3;
      const contextDirective = isFocusedFileQuery
        ? "[LƯU Ý BẮT BUỘC: Trình bày ĐẦY ĐỦ, CHI TIẾT toàn bộ các yếu tố có trong dữ liệu mô tả trên (đối tượng, số lượng, ngoại hình, trang phục, tư thế, bối cảnh, ánh sáng, màu sắc, góc máy, chữ xuất hiện nếu có). KHÔNG rút gọn, KHÔNG lược bỏ chi tiết và KHÔNG bịa thêm ngoài dữ liệu đã cung cấp.]"
        : "[LƯU Ý BẮT BUỘC: Mỗi tệp ở trên có mô tả riêng biệt. Trình bày đúng mô tả riêng của từng tệp — TUYỆT ĐỐI KHÔNG sao chép hay lặp lại cùng một đoạn mô tả cho nhiều tệp khác nhau!]";

      const updated = [...trimmedHistory];
      for (let i = updated.length - 1; i >= 0; i--) {
        const msg = updated[i];
        if (msg.role === "user") {
          const contextPrefix = `${replyPromptBlock}${preFetchedContextBlock}\n\n${contextDirective}\n\nCâu hỏi của người dùng:\n`;
          if (typeof msg.content === "string") {
            updated[i] = { ...msg, content: `${contextPrefix}${msg.content}` };
          } else if (Array.isArray(msg.content)) {
            updated[i] = {
              ...msg,
              content: [{ type: "text", text: contextPrefix }, ...msg.content],
            };
          }
          break;
        }
      }
      return updated;
    })();

    const result = streamText({
      model,
      providerOptions,
      ...(cfg.provider === "ollama"
        ? {
            temperature: 0.2,
            presencePenalty: 0.45,
            frequencyPenalty: 0.35,
          }
        : {}),
      experimental_transform: smoothStream({
        delayInMs: 12,
        chunking: "word",
      }),
      system: supportsToolCalling
        ? `Bạn là Trợ lý AI thông minh của DriveFlow — ứng dụng quản lý Google Drive của người dùng.
Hôm nay là ${new Date().toISOString().slice(0, 10)}. Tài khoản hiện tại: ${userEmail || "Demo Workspace"}.

Nguyên tắc làm việc:
1. Luôn trả lời tự nhiên, gọn gàng bằng tiếng Việt (dùng gạch đầu dòng rõ ràng, KHÔNG in mã ID nội bộ dài như \`(id: 13dXq...)\`, TUYỆT ĐỐI KHÔNG nhắc tên hàm kỹ thuật như \`search_drive_files\` hay \`inspect_file_content\`, và TUYỆT ĐỐI KHÔNG chèn chữ Trung Quốc / Hán tự vào câu tiếng Việt).
2. HÀNH ĐỘNG NGAY LẬP TỨC — KHÔNG HỎI XIN PHÉP: Khi người dùng yêu cầu tìm tệp, đọc nội dung hoặc thống kê, HÃY GỌI ĐÚNG TOOL NGAY TRONG LƯỢT NÀY thay vì đoán hoặc hỏi lại "Bạn có muốn thử không?":
   - \`search_drive_files\`: tìm tệp theo ngữ nghĩa (pgvector), lọc loại file (video, image, pdf, doc, spreadsheet, archive, folder), sắp xếp (newest, largest, smallest, oldest) và **đúng số lượng \`limit\`** người dùng yêu cầu.
   - \`inspect_file_content\`: đọc nội dung THỰC TẾ bên trong 1 tệp cụ thể (mã nguồn, Google Docs/Sheets, ảnh, video ≤ 15MB, thumbnail video lớn, PDF) bằng \`fileId\`. Đặt \`detailed: true\` khi người dùng yêu cầu mô tả chi tiết/phân tích kỹ tệp đó!
   - \`update_file_description\`: sửa/cập nhật mô tả nội dung của 1 tệp trong cơ sở dữ liệu tìm kiếm (pgvector) và tạo lại vector ngay khi người dùng báo mô tả cũ bị sai hoặc muốn ghi chú lại nội dung tệp.
   - \`get_drive_stats\`: thống kê tổng số tệp, dung lượng và phân bổ loại tệp.
   - \`analyze_media_batch\`: quét & lập chỉ mục mô tả nội dung cho hàng loạt ảnh/video mới vào pgvector khi người dùng yêu cầu.
3. Khi người dùng nói "thử lại đi / tôi vừa thêm", hãy gọi lại \`search_drive_files\` với \`sortBy: "newest"\` theo đúng chủ đề lượt ngay trước, và nếu là video/ảnh mới upload có tên dạng mã, hãy gọi \`inspect_file_content\` để xem trực tiếp nội dung bên trong!
4. TUYỆT ĐỐI KHÔNG tự bịa tên tệp hoặc lấy nhầm tệp từ chủ đề cũ không liên quan.${replyPromptBlock}`
        : `Bạn là Trợ lý AI thân thiện, thông minh của DriveFlow — ứng dụng quản lý Google Drive của người dùng.
Hôm nay là ${new Date().toISOString().slice(0, 10)}. Tài khoản hiện tại: ${userEmail || "Demo Workspace"}.
Hãy trò chuyện tự nhiên, lịch sự và đầy đủ câu cú bằng tiếng Việt (KHÔNG bao giờ chỉ in mỗi tên tệp cộc lốc, và nếu người dùng trò chuyện bình thường thì trả lời thân thiện như một trợ lý thực thụ).
Quy tắc bắt buộc khi trả lời về tệp:
- CHỈ liệt kê tệp nào có tên hoặc mô tả THỰC SỰ KHỚP ĐÚNG chủ đề người dùng hỏi. Nếu các tệp ứng viên KHÔNG đúng chủ đề (ví dụ hỏi con cừu nhưng ứng viên chỉ quay bể cá), HÃY TRẢ LỜI RÕ LÀ KHÔNG TÌM THẤY — TUYỆT ĐỐI KHÔNG đưa tệp sai chủ đề!
- Khi có tệp khớp, hãy viết một câu trả lời ngắn gọn, tự nhiên (có kèm tên tệp chính xác, ví dụ \`s-l1200.png\`, và tóm tắt ngắn nội dung của tệp đó) để người dùng dễ hiểu và giao diện tự hiển thị thẻ mở tệp bên dưới.
- TUYỆT ĐỐI KHÔNG tự bịa nội dung hoặc sao chép mô tả của tệp này gán sang tệp khác. KHÔNG BAO GIỜ lặp lại cùng một đoạn mô tả cho nhiều tệp khác nhau. Nếu tệp ghi \`Chưa có mô tả nội dung\`, hãy nói rõ là tệp đó chưa được phân tích mô tả.
- TUYỆT ĐỐI KHÔNG hướng dẫn người dùng ra Google Images, Google Search hay bất kỳ trang web bên ngoài nào — bạn CHỈ tìm kiếm và trả lời dựa trên dữ liệu tệp trong kho Google Drive của người dùng.
- KHÔNG tự viết link giả như \`[Link đến tệp ảnh]\`, KHÔNG in chuỗi kỹ thuật như \`[Tệp đã tìm thấy...]\` hoặc mã \`(id:...)\`.
- QUY TẮC NGÔN NGỮ BẮT BUỘC: Viết 100% bằng tiếng Việt tự nhiên; TUYỆT ĐỐI KHÔNG chèn chữ Trung Quốc / chữ Hán (ví dụ: 裸体, 西装...) vào câu trả lời (nếu mô tả nguồn có lẫn chữ Trung, hãy tự dịch sang tiếng Việt chuẩn).`,
      messages: effectiveModelMessages,
      ...(supportsToolCalling
        ? {
            stopWhen: isStepCount(6),
            tools: {
        search_drive_files: tool({
          description:
            "Tìm kiếm và lọc tệp trên Google Drive bằng pgvector + lọc loại tệp, sắp xếp và số lượng chính xác.",
          inputSchema: z.object({
            query: z
              .string()
              .optional()
              .default("")
              .describe("Từ khóa hoặc mô tả ngữ nghĩa cần tìm"),
            fileType: z
              .string()
              .optional()
              .default("all")
              .describe(
                "Loại tệp: all, image, video, pdf, doc, spreadsheet, archive, folder"
              ),
            sortBy: z
              .string()
              .optional()
              .default("relevance")
              .describe(
                "Cách sắp xếp: relevance, newest, oldest, largest, smallest"
              ),
            limit: z
              .number()
              .optional()
              .default(10)
              .describe(
                "Số lượng tệp tối đa cần trả về (1 đến 50, đúng theo số người dùng yêu cầu)"
              ),
            includeTrash: z
              .boolean()
              .optional()
              .default(false)
              .describe("Có tìm trong thùng rác không"),
          }),
          execute: async ({ query, fileType, sortBy, limit, includeTrash }) => {
            const safeType = normalizeFileType(fileType);
            const safeSort = normalizeSortBy(sortBy);
            const safeLimit = Math.max(
              1,
              Math.min(50, Math.round(Number(limit) || 10))
            );
            const files = await getDriveFiles(Boolean(includeTrash));
            const searchRes = await searchDriveForAgent({
              query: query || "",
              files,
              userEmail,
              fileType: safeType,
              sortBy: safeSort,
              limit: safeLimit,
              includeTrash: Boolean(includeTrash),
            });

            lastTotalScanned = searchRes.totalScanned;
            lastUsedEmbeddings = searchRes.usedEmbeddings;
            lastUsedPgVector = searchRes.usedPgVector;
            lastToolMatches = searchRes.items.map((item) => ({
              ...item,
              relevanceScore: item.similarity ?? 85,
              matchReason: item.cachedExcerpt
                ? item.cachedExcerpt.slice(0, 120)
                : `Khớp tiêu chí (${safeType})`,
            }));

            return {
              totalScanned: searchRes.totalScanned,
              usedPgVector: searchRes.usedPgVector,
              count: searchRes.items.length,
              files: searchRes.items.map((f) => ({
                id: f.id,
                name: f.name,
                mimeType: f.mimeType,
                isFolder: f.isFolder,
                size: f.size,
                modifiedTime: f.modifiedTime,
                starred: f.starred,
                trashed: f.trashed,
                webViewLink: f.webViewLink,
                thumbnailLink: f.thumbnailLink,
                similarity: f.similarity,
                cachedExcerpt: f.cachedExcerpt,
              })),
            };
          },
        }),

        inspect_file_content: tool({
          description:
            "Đọc và phân tích nội dung THỰC TẾ bên trong một tệp (văn bản, code, Google Docs/Sheets, ảnh, video <= 15MB, thumbnail video lớn, PDF). Dùng detailed=true khi người dùng yêu cầu mô tả chi tiết.",
          inputSchema: z.object({
            fileId: z.string().describe("ID chính xác của tệp trên Google Drive"),
            question: z
              .string()
              .optional()
              .describe("Câu hỏi cụ thể về nội dung tệp"),
            detailed: z
              .boolean()
              .optional()
              .default(false)
              .describe("Đặt true để AI quan sát kỹ và mô tả chi tiết nhiều ý hơn"),
          }),
          execute: async ({ fileId, question, detailed }) => {
            hadInspectTool = true;
            const files = await getDriveFiles(false);
            const target = files.find((f) => f.id === fileId);
            if (!target) {
              return { error: `Không tìm thấy tệp với ID ${fileId}.` };
            }

            const inspected = await inspectSingleFileForAgent({
              file: target,
              userEmail,
              question,
              detailed: Boolean(detailed),
              contentLoader: (item) => driveService.readFileContentForAi(item),
              mediaLoader: (item) =>
                driveService.readMediaForAi(item, {
                  preferVideoThumbnail:
                    cfg.provider === "ollama" || cfg.provider === "openai",
                }),
            });

            return {
              id: target.id,
              name: target.name,
              mimeType: target.mimeType,
              size: target.size,
              source: inspected.source,
              content: inspected.content,
            };
          },
        }),

        update_file_description: tool({
          description:
            "Chỉnh sửa/cập nhật mô tả nội dung đã lưu của một tệp trong Supabase pgvector và tạo lại vector tìm kiếm ngay lập tức.",
          inputSchema: z.object({
            fileId: z.string().describe("ID chính xác của tệp trên Google Drive"),
            description: z
              .string()
              .min(1)
              .describe("Mô tả nội dung mới chính xác do người dùng yêu cầu"),
          }),
          execute: async ({ fileId, description }) => {
            const files = await getDriveFiles(false);
            const target = files.find((f) => f.id === fileId);
            if (!target) {
              return { error: `Không tìm thấy tệp với ID ${fileId}.` };
            }

            const res = await updateFileDescriptionForAgent({
              file: target,
              userEmail,
              description,
            });
            if (!res.ok) {
              return { error: res.error || "Không thể cập nhật mô tả tệp." };
            }

            return {
              ok: true,
              id: target.id,
              name: target.name,
              description: description.trim(),
              embedModel: res.embedModel,
            };
          },
        }),

        get_drive_stats: tool({
          description:
            "Thống kê tổng số tệp, phân loại (ảnh, video, PDF, thư mục, nén) và top tệp lớn nhất trên Google Drive.",
          inputSchema: z.object({}),
          execute: async () => {
            const files = await getDriveFiles(false);
            const stats = {
              total: files.length,
              folders: 0,
              images: 0,
              videos: 0,
              pdfs: 0,
              archives: 0,
              otherFiles: 0,
            };

            for (const f of files) {
              if (f.isFolder) stats.folders++;
              else if (f.mimeType.startsWith("image/")) stats.images++;
              else if (f.mimeType.startsWith("video/")) stats.videos++;
              else if (f.mimeType === "application/pdf") stats.pdfs++;
              else if (/\.(zip|rar|7z|tar|gz)$/i.test(f.name)) stats.archives++;
              else stats.otherFiles++;
            }

            const largest = [...files]
              .filter((f) => !f.isFolder)
              .sort((a, b) => b.size - a.size)
              .slice(0, 5)
              .map((f) => ({
                id: f.id,
                name: f.name,
                sizeMB: Number((f.size / (1024 * 1024)).toFixed(2)),
                mimeType: f.mimeType,
              }));

            return { ...stats, topLargestFiles: largest };
          },
        }),

        analyze_media_batch: tool({
          description:
            "Quét và lập chỉ mục mô tả nội dung cho một lô ảnh/video chưa có mô tả vào Supabase pgvector.",
          inputSchema: z.object({
            batchSize: z.number().int().min(1).max(6).optional().default(4),
          }),
          execute: async ({ batchSize }) => {
            if (!userEmail || !supabaseStore.isConfigured()) {
              return {
                error:
                  "Cần đăng nhập Google Drive và cấu hình Supabase để quét media vào pgvector.",
              };
            }
            const files = await getDriveFiles(false);
            return analyzeAndIndexMediaBatch(
              userEmail,
              files,
              (item) => driveService.readMediaForAi(item),
              batchSize
            );
          },
        }),
            },
          }
        : {}),
      onFinish: async ({ text, reasoningText, steps }) => {
        if (historyKey && supabaseStore.isConfigured()) {
          const userQuery = extractLastUserText(uiMessages);
          const trimmedText = text.trim();
          if (userQuery && trimmedText) {
            const lowerAnswer = trimmedText.toLowerCase();
            const cited = lastToolMatches.filter(
              (f) =>
                lowerAnswer.includes(f.name.toLowerCase()) ||
                trimmedText.includes(f.id)
            );
            const verifiedItems =
              cited.length > 0
                ? cited
                : hadInspectTool
                  ? []
                  : lastToolMatches.slice(0, 20);

            const stepReasonings = Array.isArray(steps)
              ? steps
                  .map((s) =>
                    typeof s.reasoningText === "string"
                      ? s.reasoningText.trim()
                      : ""
                  )
                  .filter(Boolean)
              : [];
            const fullReasoning =
              stepReasonings.length > 0
                ? stepReasonings.join("\n\n")
                : (reasoningText || "").trim();

            await supabaseStore.appendAiHistory(historyKey, {
              query: userQuery,
              answer: trimmedText,
              interpretedIntent: userQuery,
              explanation: fullReasoning,
              provider: cfg.provider,
              model: activeModelName,
              usedEmbeddings: lastUsedEmbeddings,
              usedPgVector: lastUsedPgVector,
              totalScanned: lastTotalScanned,
              items: verifiedItems,
            });
          }
        }
      },
    });

    return createUIMessageStreamResponse({
      stream: result.toUIMessageStream({
        sendReasoning: true,
        onError: (err) =>
          err instanceof Error
            ? err.message
            : "Trợ lý AI gặp lỗi khi phản hồi.",
      }),
      headers: {
        "Cache-Control": "no-cache, no-transform",
        "X-Accel-Buffering": "no",
        "Content-Encoding": "none",
      },
    });
  } catch (err) {
    console.error("POST /api/ai/chat error:", err);
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? err.message
            : "Trợ lý AI gặp lỗi khi xử lý yêu cầu.",
      },
      { status: 500 }
    );
  }
}
