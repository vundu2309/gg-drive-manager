"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useChat } from "@ai-sdk/react";
import {
  DefaultChatTransport,
  getToolName,
  isToolUIPart,
  type UIMessage,
} from "ai";
import {
  ArrowRight,
  Brain,
  CheckCircle2,
  ChevronDown,
  Cpu,
  Database,
  Film,
  Loader2,
  SendHorizontal,
  Settings2,
  Sparkles,
  Square,
  Trash2,
  X,
} from "lucide-react";
import { FileIcon } from "@/components/FileIcon";
import { formatBytes, formatRelativeDate } from "@/lib/format";
import type {
  AiConfigPublic,
  AiSearchResponse,
  DriveItem,
} from "@/types/drive";

export interface AiChatTurn {
  id: string;
  query: string;
  response?: AiSearchResponse;
}

interface AiAssistantPanelProps {
  open: boolean;
  onClose: () => void;
  onSelectMatch: (item: DriveItem) => void;
  onOpenAiSettings: () => void;
  aiConfig: AiConfigPublic | null;
  currentFiles: DriveItem[];
  mode: "google" | "demo";
  externalQuery?: { id: number; text: string } | null;
  hydratedHistory?: AiChatTurn[];
  onClearHistory?: () => void | Promise<void>;
  onMessageCountChange?: (count: number) => void;
}

function buildDynamicPrompts(
  files: DriveItem[],
  mode: "google" | "demo"
): string[] {
  if (mode === "demo") {
    return [
      "Doanh thu quý 3 là bao nhiêu?",
      "Tài liệu nào nói về kế hoạch sản phẩm Q4?",
      "Thống kê nhanh Drive của tôi",
      "Tìm các file lớn hơn 5MB",
    ];
  }

  const prompts: string[] = [];
  const hasImages = files.some((f) => f.mimeType.startsWith("image/"));
  const hasVideos = files.some((f) => f.mimeType.startsWith("video/"));
  const hasArchivesOrCode = files.some((f) =>
    /\.(rar|zip|7z|tar|gz|json|ts|js|py)$/i.test(f.name)
  );

  prompts.push("Thống kê nhanh số lượng tệp và 5 tệp nặng nhất trên Drive");
  if (hasVideos) {
    prompts.push("Tìm 5 video mới nhất và mô tả nội dung video đầu tiên");
  }
  if (hasArchivesOrCode) {
    prompts.push("Tìm các file dự án, mã nguồn hoặc file nén (.zip/.rar)");
  }
  if (hasImages) {
    prompts.push("Tìm 10 hình ảnh gần đây nhất");
  }
  if (prompts.length < 4) {
    prompts.push("Có tệp nào tôi đã gắn sao hoặc mới sửa gần đây không?");
  }

  return prompts.slice(0, 4);
}

function getToolRunningLabel(toolName: string): string {
  switch (toolName) {
    case "search_drive_files":
      return "Đang tìm tệp trong Drive (pgvector)...";
    case "inspect_file_content":
      return "Đang đọc & phân tích nội dung tệp...";
    case "get_drive_stats":
      return "Đang thống kê kho Google Drive...";
    case "analyze_media_batch":
      return "Đang quét nội dung Ảnh/Video vào pgvector...";
    default:
      return `Đang chạy ${toolName}...`;
  }
}

function historyToUiMessages(turns: AiChatTurn[]): UIMessage[] {
  const list: UIMessage[] = [];
  for (const t of turns) {
    list.push({
      id: `${t.id}-u`,
      role: "user",
      parts: [{ type: "text", text: t.query }],
    });
    if (t.response) {
      const assistantParts: UIMessage["parts"] = [];
      if (t.response.explanation && t.response.explanation.trim()) {
        assistantParts.push({
          type: "reasoning",
          text: t.response.explanation.trim(),
          state: "done",
        });
      }
      if (t.response.items && t.response.items.length > 0) {
        assistantParts.push({
          type: "tool-search_drive_files",
          toolCallId: `${t.id}-tool`,
          state: "output-available",
          input: { query: t.query },
          output: {
            totalScanned: t.response.totalScanned,
            usedPgVector: t.response.usedPgVector,
            count: t.response.items.length,
            files: t.response.items,
          },
        } as unknown as UIMessage["parts"][number]);
      }
      if (t.response.answer) {
        assistantParts.push({ type: "text", text: t.response.answer });
      }
      if (assistantParts.length > 0) {
        list.push({
          id: `${t.id}-a`,
          role: "assistant",
          parts: assistantParts,
        });
      }
    }
  }
  return list;
}

function renderInlineFormatted(text: string) {
  // Safely render **bold**, *italic*, and `code` tokens without dangerouslySetInnerHTML
  const segments = text.split(/(\*\*[^*]+\*\*|`[^`]+`|\*[^*\n]+\*)/g);
  return segments.map((seg, i) => {
    if (seg.startsWith("**") && seg.endsWith("**") && seg.length > 4) {
      return (
        <strong key={i} className="font-semibold text-[#18181B]">
          {seg.slice(2, -2)}
        </strong>
      );
    }
    if (seg.startsWith("`") && seg.endsWith("`") && seg.length > 2) {
      return (
        <code
          key={i}
          className="rounded bg-black/[0.06] px-1 py-0.5 font-mono text-[12px] text-[#18181B]"
        >
          {seg.slice(1, -1)}
        </code>
      );
    }
    if (seg.startsWith("*") && seg.endsWith("*") && seg.length > 2) {
      return (
        <em key={i} className="italic text-[#3F3F46]">
          {seg.slice(1, -1)}
        </em>
      );
    }
    return <span key={i}>{seg}</span>;
  });
}

function FormattedAiText({ text }: { text: string }) {
  const lines = text.split("\n");
  return (
    <div className="space-y-1.5 text-[13px] leading-relaxed text-[#18181B]">
      {lines.map((line, idx) => {
        const trimmed = line.trim();
        if (!trimmed) return <div key={idx} className="h-1" />;
        const quoteMatch = trimmed.match(/^>\s?(.*)$/);
        if (quoteMatch) {
          return (
            <blockquote
              key={idx}
              className="border-l-2 border-[#D4D4D8] pl-3 text-[#52525B]"
            >
              {renderInlineFormatted(quoteMatch[1])}
            </blockquote>
          );
        }
        const headingMatch = trimmed.match(/^#{1,3}\s+(.*)$/);
        if (headingMatch) {
          return (
            <p key={idx} className="font-semibold text-[#18181B]">
              {renderInlineFormatted(headingMatch[1])}
            </p>
          );
        }
        const bulletMatch = trimmed.match(/^[-•*]\s+(.*)$/);
        if (bulletMatch) {
          return (
            <div key={idx} className="flex items-start gap-2 pl-1">
              <span className="mt-2 h-1 w-1 shrink-0 rounded-full bg-[#71717A]" />
              <div className="min-w-0 flex-1">
                {renderInlineFormatted(bulletMatch[1])}
              </div>
            </div>
          );
        }
        return <p key={idx}>{renderInlineFormatted(trimmed)}</p>;
      })}
    </div>
  );
}

export function AiAssistantPanel({
  open,
  onClose,
  onSelectMatch,
  onOpenAiSettings,
  aiConfig,
  currentFiles,
  mode,
  externalQuery,
  hydratedHistory,
  onClearHistory,
  onMessageCountChange,
}: AiAssistantPanelProps) {
  const [input, setInput] = useState("");
  const [syncingIndex, setSyncingIndex] = useState(false);
  const [analyzingMedia, setAnalyzingMedia] = useState(false);
  const [syncNotice, setSyncNotice] = useState<string | null>(null);
  const [syncProgress, setSyncProgress] = useState<number | null>(null);
  const [expandedToolIds, setExpandedToolIds] = useState<Record<string, boolean>>({});
  const [collapsedReasoningIds, setCollapsedReasoningIds] = useState<Record<string, boolean>>({});
  const [confirmClearOpen, setConfirmClearOpen] = useState(false);
  const [clearingHistory, setClearingHistory] = useState(false);
  const stopAnalyzeRef = useRef(false);
  const stopSyncRef = useRef(false);
  const scrollEndRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const lastExternalIdRef = useRef<number>(0);
  const hydratedOnceRef = useRef<boolean>(false);

  const transport = useMemo(
    () => new DefaultChatTransport({ api: "/api/ai/chat" }),
    []
  );

  const { messages, sendMessage, setMessages, status, stop, error } = useChat({
    transport,
  });

  const isStreaming = status === "streaming" || status === "submitted";

  const dynamicPrompts = useMemo(
    () => buildDynamicPrompts(currentFiles, mode),
    [currentFiles, mode]
  );

  // Hydrate saved Supabase chat history once when loaded
  useEffect(() => {
    if (
      !hydratedOnceRef.current &&
      hydratedHistory &&
      hydratedHistory.length > 0 &&
      messages.length === 0
    ) {
      hydratedOnceRef.current = true;
      setMessages(historyToUiMessages(hydratedHistory));
    }
  }, [hydratedHistory, messages.length, setMessages]);

  useEffect(() => {
    onMessageCountChange?.(
      messages.filter((m) => m.role === "user").length
    );
  }, [messages, onMessageCountChange]);

  // Accept query pushed from the top unified search bar
  useEffect(() => {
    if (
      externalQuery &&
      externalQuery.id !== lastExternalIdRef.current &&
      externalQuery.text.trim()
    ) {
      lastExternalIdRef.current = externalQuery.id;
      sendMessage({ text: externalQuery.text.trim() });
    }
  }, [externalQuery, sendMessage]);

  useEffect(() => {
    if (open) {
      scrollEndRef.current?.scrollIntoView({
        behavior: isStreaming ? "auto" : "smooth",
      });
    }
  }, [messages, open, status, isStreaming]);

  useEffect(() => {
    if (open) {
      setTimeout(() => inputRef.current?.focus(), 60);
    }
  }, [open]);

  async function handleSyncVectorIndex() {
    if (syncingIndex) {
      stopSyncRef.current = true;
      return;
    }

    setSyncingIndex(true);
    stopSyncRef.current = false;
    setSyncNotice("Đang kiểm tra và đồng bộ từng lô Vector lên pgvector...");
    setSyncProgress(0);

    try {
      let loops = 0;
      let totalNewlyIndexed = 0;
      while (!stopSyncRef.current && loops < 30) {
        loops++;
        const res = await fetch("/api/ai/sync-index", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ batchSize: 80 }),
        });
        const data = await res.json();

        if (res.status === 429 || data.rateLimited) {
          const readySoFar = Number(data.alreadyIndexed || 0);
          const total = Number(data.totalFiles || 0);
          if (total > 0) {
            setSyncProgress(Math.min(100, Math.round((readySoFar / total) * 100)));
          }
          // Wait 21s (Voyage free tier is 3 RPM) with live countdown, cancellable by Stop
          for (let sec = 21; sec > 0 && !stopSyncRef.current; sec--) {
            setSyncNotice(
              `pgvector: đã lưu ${readySoFar}/${total} tệp · API giới hạn tốc độ, tự chạy tiếp sau ${sec}s...`
            );
            await new Promise((r) => setTimeout(r, 1000));
          }
          continue;
        }

        if (!res.ok) {
          setSyncNotice(data.error || "Không thể đồng bộ Vector Index.");
          break;
        }

        totalNewlyIndexed += Number(data.newlyIndexed || 0);
        const ready =
          Number(data.alreadyIndexed || 0) + Number(data.newlyIndexed || 0);
        const total = Number(data.totalFiles || 0);
        const pct = total > 0 ? Math.min(100, Math.round((ready / total) * 100)) : 100;
        setSyncProgress(pct);

        if (data.remaining === 0 || data.newlyIndexed === 0) {
          setSyncNotice(
            `pgvector (${data.embedModel}): ${ready}/${total} tệp sẵn sàng (+${totalNewlyIndexed} mới)`
          );
          break;
        }

        setSyncNotice(
          `Đang đồng bộ pgvector: ${ready}/${total} tệp (còn ${data.remaining})...`
        );
      }

      if (stopSyncRef.current) {
        setSyncNotice(
          "Đã tạm dừng đồng bộ (các lô đã quét đã lưu vào Supabase, bấm lại để chạy tiếp)."
        );
      }
    } catch {
      setSyncNotice("Lỗi kết nối khi đồng bộ Vector Index.");
    } finally {
      setSyncingIndex(false);
    }
  }

  async function handleAnalyzeMedia() {
    if (analyzingMedia) {
      stopAnalyzeRef.current = true;
      return;
    }

    setAnalyzingMedia(true);
    stopAnalyzeRef.current = false;
    setSyncProgress(0);
    setSyncNotice("Đang khởi động quét vector hình ảnh & video...");

    try {
      let loops = 0;
      while (!stopAnalyzeRef.current && loops < 40) {
        loops++;
        const res = await fetch("/api/ai/analyze-media", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ batchSize: 4 }),
        });
        const data = await res.json();

        if (res.status === 429 || data.rateLimited) {
          const doneSoFar = Number(data.alreadyCaptioned || 0);
          const total = Number(data.totalMedia || 0);
          if (total > 0) {
            setSyncProgress(Math.min(100, Math.round((doneSoFar / total) * 100)));
          }
          for (let sec = 21; sec > 0 && !stopAnalyzeRef.current; sec--) {
            setSyncNotice(
              `Quét Media (${doneSoFar}/${total}) · API giới hạn tốc độ, tự chạy tiếp sau ${sec}s...`
            );
            await new Promise((r) => setTimeout(r, 1000));
          }
          continue;
        }

        if (!res.ok) {
          setSyncNotice(data.error || "Không thể quét nội dung Ảnh/Video.");
          break;
        }

        const doneCount =
          Number(data.alreadyCaptioned || 0) + Number(data.analyzedNow || 0);
        const totalMedia = Number(data.totalMedia || 0);
        const pct =
          totalMedia > 0
            ? Math.min(100, Math.round((doneCount / totalMedia) * 100))
            : 100;
        setSyncProgress(pct);
        const engineLabel =
          data.mode === "voyage-multimodal"
            ? "Voyage Multimodal 3.5"
            : "AI Vision/Video";

        if (data.remaining === 0 || data.analyzedNow === 0) {
          setSyncProgress(100);
          setSyncNotice(
            `Hoàn tất (${engineLabel}): đã lập chỉ mục hình ảnh ${doneCount}/${totalMedia} ảnh & video vào pgvector.`
          );
          break;
        }

        setSyncNotice(
          `Đang quét ${engineLabel}: ${doneCount}/${totalMedia} (còn ${data.remaining})...`
        );
      }
      if (stopAnalyzeRef.current) {
        setSyncNotice(
          "Đã tạm dừng quét (tiến độ đã lưu vào Supabase, bấm lại để quét tiếp)."
        );
      }
    } catch {
      setSyncProgress(null);
      setSyncNotice("Lỗi kết nối khi quét nội dung Ảnh/Video.");
    } finally {
      setAnalyzingMedia(false);
    }
  }

  async function handleConfirmClearHistory() {
    setClearingHistory(true);
    try {
      if (isStreaming) {
        stop();
      }
      await onClearHistory?.();
      setMessages([]);
      setExpandedToolIds({});
      setCollapsedReasoningIds({});
      setConfirmClearOpen(false);
      setSyncProgress(null);
      setSyncNotice("Đã xóa toàn bộ lịch sử hội thoại.");
    } finally {
      setClearingHistory(false);
    }
  }

  function handleSend(textToSend?: string) {
    const q = (textToSend ?? input).trim();
    if (!q || isStreaming) return;
    setInput("");
    sendMessage({ text: q });
  }

  const providerLabel = aiConfig?.configured
    ? `${
        aiConfig.provider === "gemini"
          ? "Gemini"
          : aiConfig.provider === "openai"
            ? "OpenAI"
            : "Ollama"
      } · ${aiConfig.activeModel}`
    : "Chưa cấu hình AI";

  if (!open) return null;

  return (
    <aside className="animate-drawer-enter flex h-full w-full shrink-0 flex-col bg-white lg:w-[390px] lg:border-l lg:border-[#E7E6E2]">
      {/* Header */}
      <div className="flex items-center justify-between gap-2 border-b border-[#E7E6E2] px-4 py-3.5">
        <div className="flex min-w-0 items-center gap-2.5">
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-indigo-50 text-indigo-600">
            <Sparkles className="h-4 w-4" />
          </div>
          <div className="min-w-0">
            <h2 className="text-[14px] font-semibold text-[#18181B]">
              Trợ lý AI Agent
            </h2>
            <button
              type="button"
              onClick={onOpenAiSettings}
              className="mt-0.5 flex cursor-pointer items-center gap-1.5 text-[11.5px] text-[#71717A] transition-colors hover:text-[#18181B]"
            >
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  aiConfig?.configured ? "bg-emerald-500" : "bg-amber-400"
                }`}
              />
              <span className="truncate font-mono">{providerLabel}</span>
            </button>
          </div>
        </div>

        <div className="flex items-center gap-1">
          {mode === "google" && aiConfig?.configured && (
            <>
              <button
                type="button"
                onClick={handleAnalyzeMedia}
                title={
                  analyzingMedia
                    ? "Dừng quét nội dung Ảnh/Video"
                    : "Dùng Gemini xem & lưu mô tả nội dung Ảnh/Video vào pgvector"
                }
                aria-label="Quét nội dung Ảnh và Video bằng AI"
                className={`flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg transition-colors ${
                  analyzingMedia
                    ? "bg-indigo-50 text-indigo-600 hover:bg-indigo-100"
                    : "text-[#71717A] hover:bg-zinc-100 hover:text-[#18181B]"
                }`}
              >
                {analyzingMedia ? (
                  <Square className="h-3.5 w-3.5 fill-indigo-600" />
                ) : (
                  <Film className="h-3.5 w-3.5" />
                )}
              </button>
              <button
                type="button"
                onClick={handleSyncVectorIndex}
                title={
                  syncingIndex
                    ? "Tạm dừng đồng bộ Vector Index"
                    : "Đồng bộ toàn bộ Vector Index lên Supabase pgvector"
                }
                aria-label="Đồng bộ AI Vector Index"
                className={`flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg transition-colors ${
                  syncingIndex
                    ? "bg-emerald-50 text-emerald-600 hover:bg-emerald-100"
                    : "text-[#71717A] hover:bg-zinc-100 hover:text-[#18181B]"
                }`}
              >
                {syncingIndex ? (
                  <Square className="h-3.5 w-3.5 fill-emerald-600" />
                ) : (
                  <Database className="h-3.5 w-3.5" />
                )}
              </button>
            </>
          )}
          {messages.length > 0 && (
            <button
              type="button"
              onClick={() => setConfirmClearOpen((prev) => !prev)}
              title="Xóa lịch sử hội thoại"
              aria-label="Xóa lịch sử hội thoại"
              className={`flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg transition-colors ${
                confirmClearOpen
                  ? "bg-rose-50 text-rose-600"
                  : "text-[#71717A] hover:bg-rose-50 hover:text-rose-600"
              }`}
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          )}
          <button
            type="button"
            onClick={onOpenAiSettings}
            title="Cài đặt AI Provider"
            aria-label="Cài đặt AI Provider"
            className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg text-[#71717A] transition-colors hover:bg-zinc-100 hover:text-[#18181B]"
          >
            <Settings2 className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label="Đóng Trợ lý AI"
            className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg text-[#71717A] transition-colors hover:bg-zinc-100 hover:text-[#18181B]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Inline Clear History Confirmation Bar */}
      {confirmClearOpen && (
        <div className="flex items-center justify-between gap-2 border-b border-rose-200 bg-rose-50/90 px-4 py-2.5 text-[12px] text-rose-900">
          <span className="font-medium">Xóa toàn bộ lịch sử hội thoại?</span>
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() => setConfirmClearOpen(false)}
              disabled={clearingHistory}
              className="cursor-pointer rounded-md border border-rose-200 bg-white px-2.5 py-1 text-[11.5px] font-medium text-[#52525B] hover:bg-zinc-50 disabled:opacity-50"
            >
              Hủy
            </button>
            <button
              type="button"
              onClick={handleConfirmClearHistory}
              disabled={clearingHistory}
              className="flex cursor-pointer items-center gap-1 rounded-md bg-rose-600 px-2.5 py-1 text-[11.5px] font-medium text-white hover:bg-rose-700 disabled:opacity-50"
            >
              {clearingHistory && <Loader2 className="h-3 w-3 animate-spin" />}
              Xóa lịch sử
            </button>
          </div>
        </div>
      )}

      {/* Scrollable Conversation Area */}
      <div className="flex-1 space-y-4 overflow-y-auto px-4 py-4">
        {syncNotice && (
          <div className="space-y-1.5 rounded-xl border border-emerald-200 bg-emerald-50/80 px-3 py-2.5 text-[12px] text-emerald-900">
            <div className="flex items-start justify-between gap-2">
              <span className="leading-snug">{syncNotice}</span>
              <div className="flex shrink-0 items-center gap-1.5">
                {syncProgress !== null && (
                  <span className="font-mono text-[11px] font-semibold tabular-nums text-emerald-700">
                    {syncProgress}%
                  </span>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setSyncNotice(null);
                    setSyncProgress(null);
                  }}
                  aria-label="Đóng thông báo tiến độ"
                  className="cursor-pointer text-emerald-700 hover:text-emerald-950"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
            {syncProgress !== null && (
              <div
                role="progressbar"
                aria-valuenow={syncProgress}
                aria-valuemin={0}
                aria-valuemax={100}
                className="h-1.5 w-full overflow-hidden rounded-full bg-emerald-200/70"
              >
                <div
                  className="h-full rounded-full bg-emerald-600 transition-[width] duration-200"
                  style={{ width: `${Math.max(4, syncProgress)}%` }}
                />
              </div>
            )}
          </div>
        )}

        {aiConfig && !aiConfig.configured && (
          <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-3.5">
            <div className="flex items-center gap-1.5 text-[13px] font-semibold text-amber-950">
              <Cpu className="h-4 w-4 text-amber-600" />
              Kết nối mô hình AI để bắt đầu
            </div>
            <p className="mt-1 text-[12px] leading-relaxed text-amber-900/80">
              Hỗ trợ Gemini API, OpenAI API hoặc Ollama chạy local miễn phí trên máy.
            </p>
            <button
              type="button"
              onClick={onOpenAiSettings}
              className="mt-2.5 inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-[#18181B] px-3 py-1.5 text-[12px] font-medium text-white hover:bg-zinc-800"
            >
              <Settings2 className="h-3.5 w-3.5" />
              Mở Cài đặt AI
            </button>
          </div>
        )}

        {messages.length === 0 ? (
          <div className="space-y-3 pt-2">
            <p className="text-[13px] leading-relaxed text-[#52525B]">
              Trò chuyện trực tiếp với AI Agent trên{" "}
              <strong className="font-semibold text-[#18181B]">
                {mode === "google" ? "Google Drive của bạn" : "Demo Workspace"}
              </strong>
              . AI tự gọi công cụ tìm kiếm `pgvector`, đọc nội dung tệp/ảnh/video và thống kê kho giúp bạn.
            </p>
            <div className="space-y-1.5 pt-1">
              <div className="text-[11.5px] font-medium text-[#71717A]">
                Gợi ý phù hợp với Drive hiện tại
              </div>
              {dynamicPrompts.map((prompt) => (
                <button
                  key={prompt}
                  type="button"
                  onClick={() => handleSend(prompt)}
                  className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-xl border border-[#E7E6E2] bg-[#FAF9F7] px-3 py-2.5 text-left text-[12.5px] text-[#27272A] transition-[background-color,border-color] duration-150 hover:border-indigo-300 hover:bg-indigo-50/40"
                >
                  <span className="leading-snug">{prompt}</span>
                  <ArrowRight className="h-3.5 w-3.5 shrink-0 text-[#A1A1AA]" />
                </button>
              ))}
            </div>
          </div>
        ) : (
          messages.map((message, msgIndex) => {
            const isLastMessage = msgIndex === messages.length - 1;
            const isCurrentMessageStreaming = isLastMessage && isStreaming;
            if (message.role === "user") {
              const userText = (message.parts || [])
                .filter(
                  (p): p is { type: "text"; text: string } => p.type === "text"
                )
                .map((p) => p.text)
                .join("\n");
              return (
                <div key={message.id} className="flex justify-end">
                  <div className="max-w-[88%] rounded-2xl rounded-br-md bg-[#18181B] px-3.5 py-2 text-[13px] leading-relaxed text-white">
                    {userText}
                  </div>
                </div>
              );
            }

            // Assistant message: render compact tool steps, formatted answer, and ONLY verified matching file cards
            const assistantParts = message.parts || [];
            const fullAssistantText = assistantParts
              .filter(
                (p): p is { type: "text"; text: string } => p.type === "text"
              )
              .map((p) => p.text)
              .join("\n")
              .toLowerCase();

            const allCandidateFiles: Array<
              DriveItem & { similarity?: number; cachedExcerpt?: string }
            > = [];
            const seenCandidateIds = new Set<string>();
            let hasInspectedFile = false;

            for (const part of assistantParts) {
              if (!isToolUIPart(part) || part.state !== "output-available") continue;
              const tName = getToolName(part);
              if (tName === "inspect_file_content") hasInspectedFile = true;
              const out = part.output as Record<string, unknown> | undefined;
              if (tName === "search_drive_files" && Array.isArray(out?.files)) {
                for (const f of out.files as Array<
                  DriveItem & { similarity?: number; cachedExcerpt?: string }
                >) {
                  if (!seenCandidateIds.has(f.id)) {
                    seenCandidateIds.add(f.id);
                    allCandidateFiles.push(f);
                  }
                }
              }
            }

            // Show ONLY files that the LLM actually confirmed in its text answer (eliminates unverified raw candidates!)
            const citedFiles = allCandidateFiles.filter((f) => {
              const lowerName = f.name.toLowerCase();
              const stem = lowerName.replace(/\.[^.]+$/, "");
              return (
                fullAssistantText.includes(lowerName) ||
                (stem.length >= 4 && fullAssistantText.includes(stem))
              );
            });

            const finalVerifiedFiles =
              citedFiles.length > 0
                ? citedFiles
                : hasInspectedFile || isCurrentMessageStreaming
                  ? []
                  : allCandidateFiles;

            return (
              <div key={message.id} className="space-y-2">
                {assistantParts.map((part, idx) => {
                  if (part.type === "reasoning" && part.text.trim()) {
                    const isThinkingNow = part.state === "streaming";
                    const reasoningKey = `${message.id}-r-${idx}`;
                    const isCollapsed = Boolean(collapsedReasoningIds[reasoningKey]);

                    return (
                      <div
                        key={idx}
                        className="overflow-hidden rounded-xl border border-indigo-200/70 bg-indigo-50/40"
                      >
                        <button
                          type="button"
                          onClick={() =>
                            setCollapsedReasoningIds((prev) => ({
                              ...prev,
                              [reasoningKey]: !prev[reasoningKey],
                            }))
                          }
                          className="flex w-full cursor-pointer items-center justify-between gap-2 px-3 py-2 text-left text-[11.5px] font-medium text-indigo-900 transition-colors hover:bg-indigo-50/80"
                        >
                          <span className="flex items-center gap-1.5">
                            {isThinkingNow ? (
                              <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-indigo-600" />
                            ) : (
                              <Brain className="h-3.5 w-3.5 shrink-0 text-indigo-600" />
                            )}
                            <span>
                              {isThinkingNow
                                ? "AI đang suy nghĩ..."
                                : "Quá trình suy nghĩ của AI"}
                            </span>
                          </span>
                          <ChevronDown
                            className={`h-3.5 w-3.5 shrink-0 text-indigo-500 transition-transform ${
                              isCollapsed ? "" : "rotate-180"
                            }`}
                          />
                        </button>
                        {!isCollapsed && (
                          <div className="max-h-60 overflow-y-auto border-t border-indigo-200/50 bg-white/75 px-3 py-2 text-[12px] leading-relaxed whitespace-pre-wrap text-[#52525B]">
                            {part.text}
                          </div>
                        )}
                      </div>
                    );
                  }

                  if (part.type === "text" && part.text.trim()) {
                    const isTextStreaming =
                      isCurrentMessageStreaming &&
                      idx === assistantParts.length - 1;
                    return (
                      <div
                        key={idx}
                        className="rounded-xl border border-[#E7E6E2] bg-[#FAF9F7] px-3.5 py-2.5"
                      >
                        <FormattedAiText text={part.text} />
                        {isTextStreaming && (
                          <span
                            aria-hidden="true"
                            className="ml-0.5 inline-block h-3.5 w-1.5 animate-pulse rounded-xs bg-indigo-500 align-middle"
                          />
                        )}
                      </div>
                    );
                  }

                  if (isToolUIPart(part)) {
                    const tName = getToolName(part);
                    const isDone = part.state === "output-available";
                    const isErr = part.state === "output-error";

                    if (!isDone && !isErr) {
                      return (
                        <div
                          key={idx}
                          className="flex items-center gap-2 rounded-lg border border-indigo-100 bg-indigo-50/60 px-3 py-2 text-[12px] text-indigo-800"
                        >
                          <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-indigo-600" />
                          <span>{getToolRunningLabel(tName)}</span>
                        </div>
                      );
                    }

                    if (isErr) {
                      const errText =
                        "errorText" in part && typeof part.errorText === "string"
                          ? part.errorText
                          : "";
                      return (
                        <div
                          key={idx}
                          className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-[12px] text-rose-700"
                        >
                          Công cụ {tName} gặp lỗi{errText ? `: ${errText}` : "."}
                        </div>
                      );
                    }

                    const output = part.output as Record<string, unknown> | undefined;

                    // Render search_drive_files as a compact collapsible step pill (raw candidates stay tucked away)
                    if (tName === "search_drive_files" && output) {
                      const matchedFiles = Array.isArray(output.files)
                        ? (output.files as Array<
                            DriveItem & {
                              similarity?: number;
                              cachedExcerpt?: string;
                            }
                          >)
                        : [];
                      const toggleKey = `${message.id}-${idx}`;
                      const isExpanded = Boolean(expandedToolIds[toggleKey]);
                      const toolInput = (
                        "input" in part && part.input && typeof part.input === "object"
                          ? (part.input as Record<string, unknown>)
                          : null
                      );

                      return (
                        <div key={idx} className="space-y-1.5">
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedToolIds((prev) => ({
                                ...prev,
                                [toggleKey]: !prev[toggleKey],
                              }))
                            }
                            className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-[#E7E6E2] bg-white px-2.5 py-1 text-[11.5px] text-[#52525B] transition-colors hover:bg-[#FAF9F7]"
                          >
                            <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
                            <span>
                              Đã rà soát {matchedFiles.length} ứng viên (quét{" "}
                              {String(output.totalScanned ?? matchedFiles.length)}{" "}
                              tệp)
                            </span>
                            {Boolean(output.usedPgVector) && (
                              <span className="rounded bg-emerald-50 px-1.5 py-0.5 font-mono text-[10px] text-emerald-700">
                                pgvector
                              </span>
                            )}
                            <ChevronDown
                              className={`h-3 w-3 text-[#71717A] transition-transform ${
                                isExpanded ? "rotate-180" : ""
                              }`}
                            />
                          </button>

                          {isExpanded && (
                            <div className="space-y-1.5 rounded-xl border border-[#E7E6E2] bg-white p-2">
                              {toolInput && (
                                <div className="rounded-lg bg-[#FAF9F7] px-2 py-1.5 font-mono text-[10.5px] text-[#52525B]">
                                  query={JSON.stringify(toolInput.query ?? "")} · type=
                                  {String(toolInput.fileType ?? "all")} · sort=
                                  {String(toolInput.sortBy ?? "relevance")} · limit=
                                  {String(toolInput.limit ?? 10)}
                                </div>
                              )}
                              {matchedFiles.map((item) => (
                                <button
                                  key={item.id}
                                  type="button"
                                  onClick={() => onSelectMatch(item)}
                                  className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-[12px] hover:bg-[#FAF9F7]"
                                >
                                  <span className="truncate font-medium text-[#18181B]">
                                    {item.name}
                                  </span>
                                  <span className="shrink-0 font-mono text-[10.5px] tabular-nums text-[#71717A]">
                                    {item.isFolder ? "Thư mục" : formatBytes(item.size)}
                                  </span>
                                </button>
                              ))}
                            </div>
                          )}
                        </div>
                      );
                    }

                    // Compact tool completion pill for inspect_file_content / get_drive_stats / analyze_media_batch
                    return (
                      <div
                        key={idx}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-[#E7E6E2] bg-white px-2.5 py-1 text-[11.5px] text-[#52525B]"
                      >
                        <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
                        <span>
                          {tName === "inspect_file_content" && output?.name
                            ? `Đã đọc nội dung "${String(output.name)}"`
                            : tName === "get_drive_stats"
                              ? "Đã thống kê Google Drive"
                              : tName === "analyze_media_batch"
                                ? `Đã quét ${String(output?.analyzedNow ?? 0)} ảnh/video vào pgvector`
                                : `Đã hoàn tất ${tName}`}
                        </span>
                      </div>
                    );
                  }

                  return null;
                })}

                {/* Final Verified Matching File Cards (ONLY files confirmed by the AI!) */}
                {finalVerifiedFiles.length > 0 && (
                  <div className="space-y-1.5 rounded-xl border border-[#E7E6E2] bg-white p-2.5">
                    <div className="px-1 text-[11px] font-medium text-[#52525B]">
                      Tệp phù hợp ({finalVerifiedFiles.length})
                    </div>
                    {finalVerifiedFiles.map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => onSelectMatch(item)}
                        className="group flex w-full cursor-pointer items-center justify-between gap-2.5 rounded-lg border border-[#F2F1ED] bg-[#FAF9F7] p-2 text-left transition-[border-color,background-color] duration-150 hover:border-blue-300 hover:bg-blue-50/40"
                      >
                        <div className="flex min-w-0 items-center gap-2.5">
                          <FileIcon item={item} size="sm" />
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              <span className="truncate text-[12.5px] font-semibold text-[#18181B]">
                                {item.name}
                              </span>
                              {typeof item.similarity === "number" &&
                                item.similarity > 0 && (
                                  <span className="shrink-0 rounded bg-indigo-50 px-1.5 py-0.5 font-mono text-[10px] font-semibold tabular-nums text-indigo-700">
                                    {item.similarity}%
                                  </span>
                                )}
                            </div>
                            {item.cachedExcerpt && (
                              <p className="mt-0.5 truncate text-[11px] text-[#71717A]">
                                {item.cachedExcerpt}
                              </p>
                            )}
                          </div>
                        </div>
                        <div className="shrink-0 text-right">
                          <div className="font-mono text-[10.5px] tabular-nums text-[#71717A]">
                            {item.isFolder ? "Thư mục" : formatBytes(item.size)}
                          </div>
                          <div className="text-[10px] text-[#A1A1AA]">
                            {formatRelativeDate(item.modifiedTime)}
                          </div>
                        </div>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            );
          })
        )}

        {isStreaming &&
          (() => {
            const lastMsg = messages[messages.length - 1];
            const lastParts =
              lastMsg?.role === "assistant" ? lastMsg.parts || [] : [];
            const hasRunningTool = lastParts.some(
              (p) =>
                isToolUIPart(p) &&
                p.state !== "output-available" &&
                p.state !== "output-error"
            );
            const lastPart = lastParts[lastParts.length - 1];
            const isActivelyTyping =
              (lastPart?.type === "text" && Boolean(lastPart.text.trim())) ||
              (lastPart?.type === "reasoning" && lastPart.state === "streaming");

            if (hasRunningTool || isActivelyTyping) return null;

            return (
              <div className="flex items-center gap-2 rounded-xl border border-indigo-100 bg-indigo-50/50 px-3 py-2 text-[12px] text-indigo-800">
                <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-indigo-600" />
                <span>
                  {status === "submitted"
                    ? "AI đang tiếp nhận và phân tích câu hỏi..."
                    : "AI đang tổng hợp câu trả lời..."}
                </span>
              </div>
            );
          })()}

        {error && (
          <div className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-[12.5px] text-rose-700">
            <div>{error.message || "Không thể kết nối Trợ lý AI."}</div>
            <button
              type="button"
              onClick={onOpenAiSettings}
              className="mt-2 inline-flex cursor-pointer items-center gap-1 rounded-md bg-rose-700 px-2.5 py-1 text-[11.5px] font-medium text-white hover:bg-rose-800"
            >
              Kiểm tra Cài đặt AI
            </button>
          </div>
        )}

        <div ref={scrollEndRef} />
      </div>

      {/* Bottom Composer with Stop / Send (16px on mobile prevents iOS Safari auto-zoom) */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          handleSend();
        }}
        className="border-t border-[#E7E6E2] bg-white px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-2.5"
      >
        <div className="flex items-center gap-2 rounded-xl border border-[#E7E6E2] bg-[#FAF9F7] px-3 py-2 focus-within:border-[#2563EB] focus-within:bg-white focus-within:ring-2 focus-within:ring-blue-500/15">
          <input
            ref={inputRef}
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="Hỏi AI tìm tệp, đọc nội dung hoặc thống kê..."
            className="w-full bg-transparent text-[16px] text-[#18181B] placeholder:text-[#A1A1AA] focus:outline-none sm:text-[13px]"
          />
          {isStreaming ? (
            <button
              type="button"
              onClick={() => stop()}
              aria-label="Dừng trả lời"
              className="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-lg bg-[#18181B] text-white transition-transform hover:bg-zinc-800 active:scale-[0.95]"
            >
              <Square className="h-3 w-3 fill-white" />
            </button>
          ) : (
            <button
              type="submit"
              disabled={!input.trim()}
              aria-label="Gửi câu hỏi AI"
              className="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-lg bg-[#2563EB] text-white transition-[background-color,transform] duration-150 hover:bg-[#1D4ED8] active:scale-[0.95] disabled:opacity-40"
            >
              <SendHorizontal className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </form>
    </aside>
  );
}
