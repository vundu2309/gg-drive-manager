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
  CornerUpLeft,
  Cpu,
  Database,
  Loader2,
  Paperclip,
  SendHorizontal,
  Settings2,
  Sparkles,
  Square,
  Trash2,
  X,
} from "lucide-react";
import { FileIcon } from "@/components/FileIcon";
import { extractClipboardImageFiles } from "@/lib/clipboard-image";
import { formatBytes, formatRelativeDate } from "@/lib/format";
import {
  DRIVE_ITEMS_DND_MIME,
  hasInternalDriveDrag,
  parseDraggedIds,
} from "@/lib/drag-drop";
import type {
  AiConfigPublic,
  AiSearchResponse,
  ChatReplyTarget,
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
  isAdmin?: boolean;
  externalQuery?: { id: number; text: string } | null;
  hydratedHistory?: AiChatTurn[];
  onClearHistory?: () => void | Promise<void>;
  onMessageCountChange?: (count: number) => void;
  onUploadPastedFiles?: (files: File[]) => Promise<DriveItem[]>;
  externalAttachedFiles?: { id: number; files: DriveItem[] } | null;
  onDropDriveItemIds?: (ids: string[]) => void;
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
    case "update_file_description":
      return "Đang cập nhật mô tả & tạo lại vector tệp...";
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
  isAdmin = true,
  externalQuery,
  hydratedHistory,
  onClearHistory,
  onMessageCountChange,
  onUploadPastedFiles,
  externalAttachedFiles,
  onDropDriveItemIds,
}: AiAssistantPanelProps) {
  const [input, setInput] = useState("");
  const [uploadingPasted, setUploadingPasted] = useState(false);
  const [isDragOverDrive, setIsDragOverDrive] = useState(false);
  const aiDragDepthRef = useRef(0);
  const lastAttachedIdRef = useRef<number>(0);
  const [syncingAi, setSyncingAi] = useState(false);
  const [syncNotice, setSyncNotice] = useState<string | null>(null);
  const [syncProgress, setSyncProgress] = useState<number | null>(null);
  const [expandedToolIds, setExpandedToolIds] = useState<Record<string, boolean>>({});
  const [collapsedReasoningIds, setCollapsedReasoningIds] = useState<Record<string, boolean>>({});
  const [confirmClearOpen, setConfirmClearOpen] = useState(false);
  const [clearingHistory, setClearingHistory] = useState(false);
  const [replyTargets, setReplyTargets] = useState<ChatReplyTarget[]>([]);
  const [highlightedMsgId, setHighlightedMsgId] = useState<string | null>(null);
  const pollTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const scrollEndRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const messageNodeRefs = useRef<Record<string, HTMLDivElement | null>>({});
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

  // Accept Drive files dropped onto AI panel or sent from multi-select "Hỏi AI"
  useEffect(() => {
    if (
      externalAttachedFiles &&
      externalAttachedFiles.id !== lastAttachedIdRef.current &&
      externalAttachedFiles.files.length > 0
    ) {
      lastAttachedIdRef.current = externalAttachedFiles.id;
      setReplyTargets((prev) => {
        const next = [...prev];
        for (const f of externalAttachedFiles.files) {
          const already = next.some(
            (t) => t.kind === "file" && t.fileId === f.id
          );
          if (already) continue;
          const fileCount = next.filter((t) => t.kind === "file").length;
          if (fileCount >= 5) break;
          next.push({
            kind: "file",
            fileId: f.id,
            fileName: f.name,
            mimeType: f.mimeType,
          });
        }
        return next;
      });
      setTimeout(() => inputRef.current?.focus(), 40);
    }
  }, [externalAttachedFiles]);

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

  function stopPollingSyncJob() {
    if (pollTimerRef.current) {
      clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }

  function applySyncJobState(job: {
    status?: string;
    percent?: number;
    message?: string;
    error?: string | null;
  }) {
    if (typeof job.percent === "number") {
      setSyncProgress(job.percent);
    }
    if (job.status === "running") {
      setSyncingAi(true);
      setSyncNotice(
        `${job.message || "Đang đồng bộ AI trên server..."} (Đóng tab vẫn chạy nền)`
      );
      return true;
    }
    stopPollingSyncJob();
    setSyncingAi(false);
    if (job.status === "completed") {
      setSyncProgress(100);
      setSyncNotice(job.message || "Hoàn tất đồng bộ AI trên server.");
    } else if (job.status === "cancelled") {
      setSyncNotice(
        job.message || "Đã dừng đồng bộ nền (tiến độ đã lưu vào Supabase)."
      );
    } else if (job.status === "failed") {
      setSyncNotice(
        job.error || job.message || "Đồng bộ nền trên server gặp lỗi."
      );
    }
    return false;
  }

  function startPollingSyncJob() {
    stopPollingSyncJob();
    pollTimerRef.current = setInterval(async () => {
      try {
        const res = await fetch("/api/ai/sync-job");
        if (!res.ok) return;
        const data = (await res.json()) as {
          job?: {
            status?: string;
            percent?: number;
            message?: string;
            error?: string | null;
          } | null;
        };
        if (data.job) {
          applySyncJobState(data.job);
        }
      } catch {
        // Ignore transient polling hiccups; workflow keeps running on server
      }
    }, 4000);
  }

  // Reattach to any active server-side durable sync workflow when panel opens or reloads
  useEffect(() => {
    if (mode !== "google") return;
    let active = true;
    (async () => {
      try {
        const res = await fetch("/api/ai/sync-job");
        if (!res.ok || !active) return;
        const data = (await res.json()) as {
          job?: {
            status?: string;
            percent?: number;
            message?: string;
            error?: string | null;
          } | null;
        };
        if (data.job?.status === "running" && active) {
          applySyncJobState(data.job);
          startPollingSyncJob();
        }
      } catch {
        // Ignore initial probe error
      }
    })();
    return () => {
      active = false;
      stopPollingSyncJob();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode]);

  async function handleUnifiedAiSync() {
    if (syncingAi) {
      setSyncNotice("Đang gửi lệnh dừng đồng bộ nền trên server...");
      try {
        await fetch("/api/ai/sync-job", { method: "DELETE" });
      } catch {
        // Ignore
      }
      stopPollingSyncJob();
      setSyncingAi(false);
      setSyncNotice(
        "Đã dừng đồng bộ nền trên server (tiến độ đã lưu vào Supabase, bấm lại để chạy tiếp)."
      );
      return;
    }

    setSyncingAi(true);
    setSyncProgress(2);
    setSyncNotice("Đang khởi động đồng bộ nền trên server (bạn có thể đóng tab)...");

    try {
      const res = await fetch("/api/ai/sync-job", { method: "POST" });
      const data = (await res.json().catch(() => ({}))) as {
        job?: {
          status?: string;
          percent?: number;
          message?: string;
          error?: string | null;
        } | null;
        error?: string;
      };

      if (!res.ok) {
        setSyncingAi(false);
        setSyncProgress(null);
        setSyncNotice(data.error || "Không thể khởi động đồng bộ AI trên server.");
        return;
      }

      if (data.job) {
        const stillRunning = applySyncJobState(data.job);
        if (stillRunning) {
          startPollingSyncJob();
        }
      } else {
        startPollingSyncJob();
      }
    } catch {
      setSyncingAi(false);
      setSyncNotice("Lỗi kết nối khi khởi động đồng bộ AI trên server.");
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
      setReplyTargets([]);
      setConfirmClearOpen(false);
      setSyncProgress(null);
      setSyncNotice("Đã xóa toàn bộ lịch sử hội thoại.");
    } finally {
      setClearingHistory(false);
    }
  }

  function addReplyTarget(target: ChatReplyTarget) {
    setReplyTargets((prev) => {
      if (target.kind === "message") {
        // Keep at most one quoted message alongside any attached file replies
        const withoutMessage = prev.filter((item) => item.kind !== "message");
        const alreadySame = prev.some(
          (item) => item.kind === "message" && item.messageId === target.messageId
        );
        if (alreadySame) return prev;
        return [target, ...withoutMessage];
      }
      if (prev.some((item) => item.kind === "file" && item.fileId === target.fileId)) {
        return prev;
      }
      const fileCount = prev.filter((item) => item.kind === "file").length;
      if (fileCount >= 4) {
        return prev;
      }
      return [...prev, target];
    });
    setTimeout(() => inputRef.current?.focus(), 30);
  }

  function removeReplyTarget(target: ChatReplyTarget) {
    setReplyTargets((prev) =>
      prev.filter((item) => {
        if (target.kind === "message" && item.kind === "message") {
          return item.messageId !== target.messageId;
        }
        if (target.kind === "file" && item.kind === "file") {
          return item.fileId !== target.fileId;
        }
        return true;
      })
    );
  }

  function isFileInReply(fileId: string): boolean {
    return replyTargets.some((t) => t.kind === "file" && t.fileId === fileId);
  }

  function scrollToMessage(messageId: string) {
    const node = messageNodeRefs.current[messageId];
    if (!node) return;
    node.scrollIntoView({ behavior: "smooth", block: "center" });
    setHighlightedMsgId(messageId);
    setTimeout(() => {
      setHighlightedMsgId((cur) => (cur === messageId ? null : cur));
    }, 1400);
  }

  async function handlePasteInComposer(e: React.ClipboardEvent<HTMLInputElement>) {
    if (!onUploadPastedFiles || uploadingPasted) return;
    const images = extractClipboardImageFiles(e.clipboardData);
    if (images.length === 0) return;

    e.preventDefault();
    setUploadingPasted(true);
    try {
      const uploadedItems = await onUploadPastedFiles(images);
      for (const item of uploadedItems) {
        addReplyTarget({
          kind: "file",
          fileId: item.id,
          fileName: item.name,
          mimeType: item.mimeType,
          isFolder: item.isFolder,
          size: item.size,
        });
      }
    } finally {
      setUploadingPasted(false);
    }
  }

  function handleSend(textToSend?: string) {
    const q = (textToSend ?? input).trim();
    if (!q || isStreaming) return;
    setInput("");
    if (replyTargets.length > 0 && textToSend === undefined) {
      const currentTargets = [...replyTargets];
      setReplyTargets([]);
      sendMessage(
        {
          text: q,
          metadata: { replyTargets: currentTargets },
        },
        {
          body: { replyContext: currentTargets },
        }
      );
      return;
    }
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
    <aside
      onDragEnter={(e) => {
        if (!hasInternalDriveDrag(e.dataTransfer)) return;
        e.preventDefault();
        e.stopPropagation();
        aiDragDepthRef.current++;
        setIsDragOverDrive(true);
      }}
      onDragOver={(e) => {
        if (!hasInternalDriveDrag(e.dataTransfer)) return;
        e.preventDefault();
        e.stopPropagation();
        e.dataTransfer.dropEffect = "copy";
      }}
      onDragLeave={(e) => {
        if (!hasInternalDriveDrag(e.dataTransfer)) return;
        e.preventDefault();
        e.stopPropagation();
        aiDragDepthRef.current--;
        if (aiDragDepthRef.current <= 0) {
          aiDragDepthRef.current = 0;
          setIsDragOverDrive(false);
        }
      }}
      onDrop={(e) => {
        if (!hasInternalDriveDrag(e.dataTransfer)) return;
        e.preventDefault();
        e.stopPropagation();
        aiDragDepthRef.current = 0;
        setIsDragOverDrive(false);
        const ids = parseDraggedIds(
          e.dataTransfer.getData(DRIVE_ITEMS_DND_MIME)
        );
        if (ids.length === 0) return;
        if (onDropDriveItemIds) {
          onDropDriveItemIds(ids);
        } else {
          const matched = currentFiles.filter((f) => ids.includes(f.id));
          if (matched.length > 0) {
            setReplyTargets((prev) => {
              const next = [...prev];
              for (const f of matched) {
                if (next.some((t) => t.kind === "file" && t.fileId === f.id)) continue;
                if (next.filter((t) => t.kind === "file").length >= 5) break;
                next.push({
                  kind: "file",
                  fileId: f.id,
                  fileName: f.name,
                  mimeType: f.mimeType,
                });
              }
              return next;
            });
            setTimeout(() => inputRef.current?.focus(), 40);
          }
        }
      }}
      className={`animate-drawer-enter relative flex h-full w-full shrink-0 flex-col bg-white transition-[box-shadow] duration-150 lg:w-[390px] lg:border-l lg:border-[#E7E6E2] ${
        isDragOverDrive ? "ring-2 ring-inset ring-indigo-500" : ""
      }`}
    >
      {isDragOverDrive && (
        <div className="pointer-events-none absolute inset-0 z-30 flex flex-col items-center justify-center bg-indigo-50/85 p-6 text-center backdrop-blur-[1px]">
          <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-indigo-600 text-white shadow-md">
            <Sparkles className="h-6 w-6" />
          </div>
          <p className="mt-3 text-[14px] font-semibold text-indigo-950">
            Thả tệp vào đây để hỏi AI
          </p>
          <p className="mt-1 text-[12px] text-indigo-700">
            Tệp sẽ được đính kèm vào khung chat để phân tích trực tiếp
          </p>
        </div>
      )}
      {/* Header */}
      <div className="flex items-center justify-between gap-2 border-b border-[#E7E6E2] px-4 py-3.5">
        <div className="flex min-w-0 flex-1 items-center gap-2.5">
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-indigo-50 text-indigo-600">
            <Sparkles className="h-4 w-4" />
          </div>
          <div className="min-w-0 flex-1">
            <h2 className="truncate text-[14px] font-semibold text-[#18181B]">
              Trợ lý AI Agent
            </h2>
            <button
              type="button"
              onClick={onOpenAiSettings}
              className="mt-0.5 flex max-w-full min-w-0 cursor-pointer items-center gap-1.5 text-[11.5px] text-[#71717A] transition-colors hover:text-[#18181B]"
            >
              <span
                className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                  aiConfig?.configured ? "bg-emerald-500" : "bg-amber-400"
                }`}
              />
              <span className="truncate font-mono">{providerLabel}</span>
            </button>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {mode === "google" && aiConfig?.configured && isAdmin && (
            <button
              type="button"
              onClick={handleUnifiedAiSync}
              title={
                syncingAi
                  ? "Tạm dừng đồng bộ AI"
                  : "Đồng bộ toàn bộ tệp & quét ảnh/video lên pgvector"
              }
              aria-label="Đồng bộ AI Vector và Ảnh/Video"
              className={`flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-2 text-[11.5px] font-medium transition-colors ${
                syncingAi
                  ? "bg-indigo-50 text-indigo-700 hover:bg-indigo-100"
                  : "text-[#52525B] hover:bg-zinc-100 hover:text-[#18181B]"
              }`}
            >
              {syncingAi ? (
                <>
                  <Square className="h-3 w-3 fill-indigo-600 text-indigo-600" />
                  <span>Dừng</span>
                </>
              ) : (
                <>
                  <Database className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">Đồng bộ AI</span>
                </>
              )}
            </button>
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
          {isAdmin && (
            <button
              type="button"
              onClick={onOpenAiSettings}
              title="Cài đặt AI Provider"
              aria-label="Cài đặt AI Provider"
              className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg text-[#71717A] transition-colors hover:bg-zinc-100 hover:text-[#18181B]"
            >
              <Settings2 className="h-4 w-4" />
            </button>
          )}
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
              const msgReplyTargets = (
                message.metadata as { replyTargets?: ChatReplyTarget[] } | undefined
              )?.replyTargets;
              const isHighlighted = highlightedMsgId === message.id;

              return (
                <div
                  key={message.id}
                  ref={(el) => {
                    messageNodeRefs.current[message.id] = el;
                  }}
                  className={`group flex flex-col items-end gap-1 rounded-xl transition-colors duration-300 ${
                    isHighlighted ? "bg-indigo-50/70 p-1" : ""
                  }`}
                >
                  {Array.isArray(msgReplyTargets) && msgReplyTargets.length > 0 && (
                    <div className="flex max-w-[88%] flex-wrap justify-end gap-1">
                      {msgReplyTargets.map((target) =>
                        target.kind === "message" ? (
                          <button
                            key={`rm-${target.messageId}`}
                            type="button"
                            onClick={() => scrollToMessage(target.messageId)}
                            className="inline-flex max-w-full cursor-pointer items-center gap-1 rounded-lg border border-[#E7E6E2] bg-[#FAF9F7] px-2 py-0.5 text-[11px] text-[#52525B] transition-colors hover:border-indigo-300 hover:bg-indigo-50/50"
                          >
                            <CornerUpLeft className="h-3 w-3 shrink-0 text-indigo-500" />
                            <span className="shrink-0 font-medium text-[#18181B]">
                              {target.role === "assistant" ? "AI:" : "Bạn:"}
                            </span>
                            <span className="truncate">{target.excerpt}</span>
                          </button>
                        ) : (
                          <button
                            key={`rf-${target.fileId}`}
                            type="button"
                            onClick={() => {
                              const found = currentFiles.find(
                                (f) => f.id === target.fileId
                              );
                              if (found) onSelectMatch(found);
                            }}
                            className="inline-flex max-w-full cursor-pointer items-center gap-1 rounded-lg border border-blue-200/80 bg-blue-50/70 px-2 py-0.5 text-[11px] font-medium text-blue-800 transition-colors hover:bg-blue-100/70"
                          >
                            <Paperclip className="h-3 w-3 shrink-0 text-blue-600" />
                            <span className="truncate">{target.fileName}</span>
                          </button>
                        )
                      )}
                    </div>
                  )}
                  <div className="flex max-w-[92%] items-center justify-end gap-1.5">
                    {userText.trim() && (
                      <button
                        type="button"
                        onClick={() =>
                          addReplyTarget({
                            kind: "message",
                            messageId: message.id,
                            role: "user",
                            excerpt: userText.trim().slice(0, 120),
                          })
                        }
                        title="Trả lời tin nhắn này"
                        aria-label="Trả lời tin nhắn này"
                        className="flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-[#A1A1AA] opacity-100 transition-all hover:bg-zinc-100 hover:text-[#18181B] sm:opacity-0 sm:group-hover:opacity-100 sm:focus:opacity-100"
                      >
                        <CornerUpLeft className="h-3.5 w-3.5" />
                      </button>
                    )}
                    <div className="rounded-2xl rounded-br-md bg-[#18181B] px-3.5 py-2 text-[13px] leading-relaxed text-white">
                      {userText}
                    </div>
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
            // Also check currentFiles as fallback for non-tool models (e.g. Ollama qwen2.5vl) so clickable file cards still render!
            const hasToolCandidates = allCandidateFiles.length > 0;
            const lookupPool: Array<
              DriveItem & { similarity?: number; cachedExcerpt?: string }
            > = hasToolCandidates ? allCandidateFiles : currentFiles;
            const citedFiles = lookupPool.filter((f) => {
              const lowerName = f.name.toLowerCase();
              if (fullAssistantText.includes(lowerName)) return true;
              // Only allow stem matching when candidates came from actual tool results (prevents "images.jpeg" matching "Google Images")
              if (!hasToolCandidates) return false;
              const stem = lowerName.replace(/\.[^.]+$/, "");
              return stem.length >= 6 && fullAssistantText.includes(stem);
            });

            const finalVerifiedFiles =
              citedFiles.length > 0
                ? citedFiles
                : hasInspectedFile || isCurrentMessageStreaming
                  ? []
                  : allCandidateFiles;

            const isAssistantHighlighted = highlightedMsgId === message.id;

            return (
              <div
                key={message.id}
                ref={(el) => {
                  messageNodeRefs.current[message.id] = el;
                }}
                className={`space-y-2 rounded-xl transition-colors duration-300 ${
                  isAssistantHighlighted ? "bg-indigo-50/70 p-1" : ""
                }`}
              >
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
                        className="group relative rounded-xl border border-[#E7E6E2] bg-[#FAF9F7] px-3.5 py-2.5"
                      >
                        <FormattedAiText text={part.text} />
                        {isTextStreaming && (
                          <span
                            aria-hidden="true"
                            className="ml-0.5 inline-block h-3.5 w-1.5 animate-pulse rounded-xs bg-indigo-500 align-middle"
                          />
                        )}
                        {!isTextStreaming && (
                          <div className="mt-1.5 flex justify-end border-t border-[#ECEBE7] pt-1.5">
                            <button
                              type="button"
                              onClick={() =>
                                addReplyTarget({
                                  kind: "message",
                                  messageId: message.id,
                                  role: "assistant",
                                  excerpt: part.text.trim().slice(0, 140),
                                })
                              }
                              aria-label="Trả lời tin nhắn AI này"
                              className="inline-flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium text-[#71717A] transition-colors hover:bg-zinc-200/60 hover:text-[#18181B]"
                            >
                              <CornerUpLeft className="h-3 w-3" />
                              <span>Trả lời</span>
                            </button>
                          </div>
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
                              {matchedFiles.map((item) => {
                                const pinned = isFileInReply(item.id);
                                return (
                                  <div
                                    key={item.id}
                                    className="flex items-center gap-1 rounded-lg hover:bg-[#FAF9F7]"
                                  >
                                    <button
                                      type="button"
                                      onClick={() => onSelectMatch(item)}
                                      className="flex min-w-0 flex-1 cursor-pointer items-center justify-between gap-2 px-2 py-1.5 text-left text-[12px]"
                                    >
                                      <span className="truncate font-medium text-[#18181B]">
                                        {item.name}
                                      </span>
                                      <span className="shrink-0 font-mono text-[10.5px] tabular-nums text-[#71717A]">
                                        {item.isFolder ? "Thư mục" : formatBytes(item.size)}
                                      </span>
                                    </button>
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        addReplyTarget({
                                          kind: "file",
                                          fileId: item.id,
                                          fileName: item.name,
                                          mimeType: item.mimeType,
                                          isFolder: item.isFolder,
                                          size: item.size,
                                          cachedExcerpt: item.cachedExcerpt,
                                        });
                                      }}
                                      title={`Trả lời / hỏi trực tiếp về ${item.name}`}
                                      aria-label={`Trả lời tệp ${item.name}`}
                                      className={`mr-1 flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-md transition-colors ${
                                        pinned
                                          ? "bg-blue-100 text-blue-700"
                                          : "text-[#71717A] hover:bg-zinc-200/70 hover:text-[#18181B]"
                                      }`}
                                    >
                                      <CornerUpLeft className="h-3 w-3" />
                                    </button>
                                  </div>
                                );
                              })}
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
                            : tName === "update_file_description" && output?.name
                              ? `Đã cập nhật mô tả cho "${String(output.name)}"`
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
                    {finalVerifiedFiles.map((item) => {
                      const pinned = isFileInReply(item.id);
                      return (
                        <div
                          key={item.id}
                          className={`group flex w-full items-center gap-1.5 rounded-lg border p-2 transition-[border-color,background-color] duration-150 ${
                            pinned
                              ? "border-blue-300 bg-blue-50/50"
                              : "border-[#F2F1ED] bg-[#FAF9F7] hover:border-blue-300 hover:bg-blue-50/40"
                          }`}
                        >
                          <button
                            type="button"
                            onClick={() => onSelectMatch(item)}
                            className="flex min-w-0 flex-1 cursor-pointer items-center justify-between gap-2.5 text-left"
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
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              addReplyTarget({
                                kind: "file",
                                fileId: item.id,
                                fileName: item.name,
                                mimeType: item.mimeType,
                                isFolder: item.isFolder,
                                size: item.size,
                                cachedExcerpt: item.cachedExcerpt,
                              });
                            }}
                            title={`Trả lời / hỏi trực tiếp về ${item.name}`}
                            aria-label={`Trả lời tệp ${item.name}`}
                            className={`flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-md border transition-colors ${
                              pinned
                                ? "border-blue-300 bg-blue-100 text-blue-700"
                                : "border-transparent text-[#71717A] hover:border-blue-200 hover:bg-white hover:text-blue-700"
                            }`}
                          >
                            <CornerUpLeft className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      );
                    })}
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

      {/* Bottom Composer with Reply Context Preview + Stop / Send */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          handleSend();
        }}
        className="border-t border-[#E7E6E2] bg-white px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-2.5"
      >
        {replyTargets.length > 0 && (
          <div
            aria-label="Đang trả lời"
            className="mb-2 space-y-1.5 rounded-xl border border-indigo-200/80 bg-indigo-50/50 px-2.5 py-2"
          >
            <div className="flex items-center justify-between gap-2 text-[11px] font-medium text-indigo-900">
              <span className="flex items-center gap-1">
                <CornerUpLeft className="h-3 w-3 text-indigo-600" />
                <span>
                  Đang trả lời ({replyTargets.length})
                </span>
              </span>
              {replyTargets.length > 1 && (
                <button
                  type="button"
                  onClick={() => setReplyTargets([])}
                  className="cursor-pointer text-[10.5px] text-indigo-700 hover:underline"
                >
                  Xóa tất cả
                </button>
              )}
            </div>
            <div className="space-y-1">
              {replyTargets.map((target) =>
                target.kind === "message" ? (
                  <div
                    key={`composer-m-${target.messageId}`}
                    className="flex items-center justify-between gap-2 rounded-lg border border-indigo-200/60 bg-white px-2 py-1 text-[11.5px]"
                  >
                    <div className="min-w-0 flex-1 border-l-2 border-indigo-500 pl-2">
                      <div className="text-[10.5px] font-semibold text-indigo-700">
                        {target.role === "assistant"
                          ? "Tin nhắn của AI"
                          : "Tin nhắn của bạn"}
                      </div>
                      <p className="truncate text-[#52525B]">{target.excerpt}</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => removeReplyTarget(target)}
                      aria-label="Bỏ trả lời tin nhắn"
                      className="flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded text-[#71717A] hover:bg-zinc-100 hover:text-[#18181B]"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                ) : (
                  <div
                    key={`composer-f-${target.fileId}`}
                    className="flex items-center justify-between gap-2 rounded-lg border border-blue-200/70 bg-white px-2 py-1 text-[11.5px]"
                  >
                    <div className="flex min-w-0 flex-1 items-center gap-1.5">
                      <Paperclip className="h-3.5 w-3.5 shrink-0 text-blue-600" />
                      <div className="min-w-0 flex-1">
                        <div className="truncate font-semibold text-[#18181B]">
                          {target.fileName}
                        </div>
                        {target.cachedExcerpt && (
                          <p className="truncate text-[10.5px] text-[#71717A]">
                            {target.cachedExcerpt}
                          </p>
                        )}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => removeReplyTarget(target)}
                      aria-label={`Bỏ trả lời tệp ${target.fileName}`}
                      className="flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded text-[#71717A] hover:bg-zinc-100 hover:text-[#18181B]"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                )
              )}
            </div>
          </div>
        )}
        <div className="flex items-center gap-2 rounded-xl border border-[#E7E6E2] bg-[#FAF9F7] px-3 py-2 focus-within:border-[#2563EB] focus-within:bg-white focus-within:ring-2 focus-within:ring-blue-500/15">
          <input
            ref={inputRef}
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onPaste={handlePasteInComposer}
            onKeyDown={(e) => {
              if (e.key === "Escape" && replyTargets.length > 0) {
                e.preventDefault();
                setReplyTargets([]);
              }
            }}
            placeholder={
              uploadingPasted
                ? "Đang tải ảnh vừa dán lên Drive & đồng bộ AI..."
                : replyTargets.length > 0
                  ? "Nhập câu hỏi trả lời cho ngữ cảnh đã chọn..."
                  : "Hỏi AI tìm tệp hoặc Ctrl+V dán ảnh..."
            }
            className="w-full bg-transparent text-[16px] text-[#18181B] placeholder:text-[#A1A1AA] focus:outline-none sm:text-[13px]"
          />
          {uploadingPasted && (
            <Loader2 className="h-4 w-4 shrink-0 animate-spin text-[#2563EB]" />
          )}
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
