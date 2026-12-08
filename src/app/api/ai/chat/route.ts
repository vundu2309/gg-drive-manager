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
import { getStoredGoogleSession } from "@/lib/auth";
import { driveService } from "@/lib/drive-service";
import { supabaseStore } from "@/lib/supabase-store";
import {
  analyzeAndIndexMediaBatch,
  inspectSingleFileForAgent,
  searchDriveForAgent,
} from "@/lib/ai-search";
import type { AiSearchMatch, DriveItem } from "@/types/drive";

export const maxDuration = 60;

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
      // Convert synthetic hydrated history tool parts (no Gemini 3 thoughtSignature) into text context for the LLM
      const maybeTool = part as {
        type?: string;
        toolCallId?: string;
        output?: { files?: Array<{ id?: string; name?: string }> };
      };
      if (
        typeof maybeTool.toolCallId === "string" &&
        maybeTool.toolCallId.endsWith("-tool")
      ) {
        const names = (maybeTool.output?.files || [])
          .slice(0, 15)
          .map((f) => `${f.name} (id:${f.id})`)
          .join(", ");
        if (names) {
          cleanedParts.push({
            type: "text",
            text: `[Tệp đã tìm thấy ở lượt này: ${names}]`,
          });
        }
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

export async function POST(request: NextRequest) {
  try {
    const body = (await request.json()) as { messages?: UIMessage[] };
    const uiMessages = Array.isArray(body.messages) ? body.messages : [];

    if (uiMessages.length === 0) {
      return NextResponse.json(
        { error: "Thiếu nội dung tin nhắn." },
        { status: 400 }
      );
    }

    const session = await getStoredGoogleSession();
    const userEmail = session?.user?.email;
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
        ...(isCustomBase ? { baseURL: cfg.openAiBaseUrl } : {}),
      });
      model = isCustomBase
        ? openai.chat(cfg.openAiModel)
        : openai(cfg.openAiModel);
      activeModelName = cfg.openAiModel;
    } else {
      const ollama = createOpenAI({
        baseURL: `${cfg.ollamaBaseUrl}/v1`,
        apiKey: "ollama",
      });
      model = ollama.chat(cfg.ollamaModel);
      activeModelName = cfg.ollamaModel;
    }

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

    const result = streamText({
      model,
      providerOptions,
      experimental_transform: smoothStream({
        delayInMs: 12,
        chunking: "word",
      }),
      system: `Bạn là Trợ lý AI thông minh của DriveFlow — ứng dụng quản lý Google Drive của người dùng.
Hôm nay là ${new Date().toISOString().slice(0, 10)}. Tài khoản hiện tại: ${userEmail || "Demo Workspace"}.

Nguyên tắc làm việc:
1. Luôn trả lời tự nhiên, gọn gàng bằng tiếng Việt (dùng gạch đầu dòng rõ ràng, KHÔNG in mã ID nội bộ dài như \`(id: 13dXq...)\` ra cho người dùng đọc).
2. Khi người dùng hỏi về tệp trên Drive, HÃY DÙNG ĐÚNG TOOL thay vì đoán:
   - \`search_drive_files\`: tìm tệp theo ngữ nghĩa (pgvector), lọc loại file (video, image, pdf, doc, spreadsheet, archive, folder), sắp xếp (newest, largest, smallest, oldest) và **đúng số lượng \`limit\`** người dùng yêu cầu.
   - \`inspect_file_content\`: đọc nội dung THỰC TẾ bên trong 1 tệp cụ thể (mã nguồn, Google Docs/Sheets, ảnh, video ≤ 15MB, thumbnail video lớn, PDF) bằng \`fileId\`. Khi người dùng hỏi "nội dung của file đó là gì?" hoặc tìm video theo nội dung mà tên file là mã ngẫu nhiên (như Uo71.mp4), hãy gọi \`inspect_file_content\` trên các ứng viên phù hợp!
   - \`get_drive_stats\`: thống kê tổng số tệp, dung lượng và phân bổ loại tệp.
   - \`analyze_media_batch\`: quét & lập chỉ mục mô tả nội dung cho hàng loạt ảnh/video mới vào pgvector khi người dùng yêu cầu.
3. Khi người dùng nói "thử lại đi / tôi vừa thêm", hãy gọi lại \`search_drive_files\` với \`sortBy: "newest"\` theo đúng chủ đề lượt ngay trước, và nếu là video/ảnh mới upload có tên dạng mã, hãy gọi \`inspect_file_content\` để xem trực tiếp nội dung bên trong!
4. TUYỆT ĐỐI KHÔNG tự bịa tên tệp hoặc lấy nhầm tệp từ chủ đề cũ không liên quan.`,
      messages: modelMessages,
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
            "Đọc và phân tích nội dung THỰC TẾ bên trong một tệp (văn bản, code, Google Docs/Sheets, ảnh, video <= 15MB, thumbnail video lớn, PDF).",
          inputSchema: z.object({
            fileId: z.string().describe("ID chính xác của tệp trên Google Drive"),
            question: z
              .string()
              .optional()
              .describe("Câu hỏi cụ thể về nội dung tệp"),
          }),
          execute: async ({ fileId, question }) => {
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
      onFinish: async ({ text, reasoningText, steps }) => {
        if (userEmail && supabaseStore.isConfigured()) {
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

            await supabaseStore.appendAiHistory(userEmail, {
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
      stream: result.toUIMessageStream({ sendReasoning: true }),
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
