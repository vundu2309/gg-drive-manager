"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowRight,
  Cpu,
  Database,
  Film,
  Loader2,
  RotateCcw,
  SendHorizontal,
  Settings2,
  Sparkles,
  Square,
  X,
} from "lucide-react";
import { FileIcon } from "@/components/FileIcon";
import { formatBytes, formatRelativeDate } from "@/lib/format";
import type {
  AiConfigPublic,
  AiSearchMatch,
  AiSearchResponse,
  DriveItem,
} from "@/types/drive";

export interface AiChatTurn {
  id: string;
  query: string;
  loading?: boolean;
  error?: string;
  needsConfig?: boolean;
  response?: AiSearchResponse;
}

interface AiAssistantPanelProps {
  open: boolean;
  onClose: () => void;
  onSelectMatch: (item: AiSearchMatch) => void;
  onOpenAiSettings: () => void;
  aiConfig: AiConfigPublic | null;
  currentFiles: DriveItem[];
  mode: "google" | "demo";
  externalQuery?: { id: number; text: string } | null;
  turns: AiChatTurn[];
  onTurnsChange: React.Dispatch<React.SetStateAction<AiChatTurn[]>>;
  onClearHistory?: () => void;
}

function buildDynamicPrompts(
  files: DriveItem[],
  mode: "google" | "demo"
): string[] {
  if (mode === "demo") {
    return [
      "Doanh thu quý 3 là bao nhiêu?",
      "Tài liệu nào nói về kế hoạch sản phẩm Q4?",
      "Tìm các file lớn hơn 5MB",
      "Tôi có ảnh nào chụp chuyến đi cùng team không?",
    ];
  }

  const prompts: string[] = [];
  const hasImages = files.some((f) => f.mimeType.startsWith("image/"));
  const hasArchivesOrCode = files.some((f) =>
    /\.(rar|zip|7z|tar|gz|json|ts|js|py)$/i.test(f.name)
  );
  const hasDocs = files.some(
    (f) =>
      f.mimeType === "application/pdf" ||
      f.mimeType.includes("document") ||
      f.mimeType.includes("spreadsheet")
  );
  const firstNamedFile = files.find((f) => !f.isFolder);

  prompts.push("Những tệp nào có dung lượng lớn nhất trên Drive của tôi?");
  if (hasArchivesOrCode) {
    prompts.push("Tìm các file dự án, mã nguồn hoặc file nén (.zip/.rar)");
  }
  if (hasImages) {
    prompts.push("Tìm các hình ảnh và tệp media gần đây");
  }
  if (hasDocs) {
    prompts.push("Liệt kê các tài liệu PDF hoặc văn bản quan trọng");
  }
  if (prompts.length < 4 && firstNamedFile) {
    const keyword = firstNamedFile.name
      .replace(/\.[^.]+$/, "")
      .split(/[-_\s]+/)[0];
    if (keyword && keyword.length >= 3) {
      prompts.push(`Tìm tất cả tệp liên quan đến "${keyword}"`);
    }
  }
  if (prompts.length < 4) {
    prompts.push("Có tệp nào tôi đã gắn sao hoặc mới sửa gần đây không?");
  }

  return prompts.slice(0, 4);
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
  turns,
  onTurnsChange,
  onClearHistory,
}: AiAssistantPanelProps) {
  const [input, setInput] = useState("");
  const [syncingIndex, setSyncingIndex] = useState(false);
  const [analyzingMedia, setAnalyzingMedia] = useState(false);
  const [syncNotice, setSyncNotice] = useState<string | null>(null);
  const stopAnalyzeRef = useRef(false);
  const scrollEndRef = useRef<HTMLDivElement>(null);

  async function handleAnalyzeMedia() {
    if (analyzingMedia) {
      stopAnalyzeRef.current = true;
      return;
    }

    setAnalyzingMedia(true);
    stopAnalyzeRef.current = false;
    setSyncNotice("Đang khởi động Gemini quét nội dung Ảnh & Video...");

    try {
      let loops = 0;
      while (!stopAnalyzeRef.current && loops < 25) {
        loops++;
        const res = await fetch("/api/ai/analyze-media", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ batchSize: 4 }),
        });
        const data = await res.json();
        if (!res.ok) {
          setSyncNotice(data.error || "Không thể quét nội dung Ảnh/Video.");
          break;
        }

        const doneCount = data.alreadyCaptioned + data.analyzedNow;
        if (data.remaining === 0 || data.analyzedNow === 0) {
          setSyncNotice(
            `Hoàn tất: AI đã hiểu nội dung ${doneCount}/${data.totalMedia} ảnh & video (đã lưu vào pgvector).`
          );
          break;
        }

        setSyncNotice(
          `Đang quét AI Vision/Video: ${doneCount}/${data.totalMedia} (còn ${data.remaining})...`
        );
      }
      if (stopAnalyzeRef.current) {
        setSyncNotice("Đã tạm dừng quét (tiến độ đã lưu vào Supabase, bấm lại để quét tiếp).");
      }
    } catch {
      setSyncNotice("Lỗi kết nối khi quét nội dung Ảnh/Video.");
    } finally {
      setAnalyzingMedia(false);
    }
  }

  async function handleSyncVectorIndex() {
    setSyncingIndex(true);
    setSyncNotice(null);
    try {
      const res = await fetch("/api/ai/sync-index", { method: "POST" });
      const data = await res.json();
      if (!res.ok) {
        setSyncNotice(data.error || "Không thể đồng bộ Vector Index.");
      } else {
        setSyncNotice(
          `pgvector: ${data.alreadyIndexed + data.newlyIndexed}/${data.totalFiles} tệp sẵn sàng (+${data.newlyIndexed} mới)`
        );
      }
    } catch {
      setSyncNotice("Lỗi kết nối khi đồng bộ Vector Index.");
    } finally {
      setSyncingIndex(false);
    }
  }
  const inputRef = useRef<HTMLInputElement>(null);
  const lastExternalIdRef = useRef<number>(0);

  const dynamicPrompts = useMemo(
    () => buildDynamicPrompts(currentFiles, mode),
    [currentFiles, mode]
  );

  const submitQuery = async (rawText: string) => {
    const q = rawText.trim();
    if (!q) return;

    // Capture last 12 turns for chat memory, but ONLY pin contextFileIds from the immediately preceding turn
    // so an unrelated older turn (e.g. cat memes) never pollutes a fresh topic (e.g. fish videos).
    const completedTurns = turns.filter((t) => t.response);
    const history = completedTurns.slice(-12).map((t) => ({
      query: t.query,
      answer: t.response?.answer || t.response?.explanation || "",
      fileIds: (t.response?.items || []).map((i) => i.id),
      fileNames: (t.response?.items || []).map((i) => i.name),
    }));
    const lastTurn = completedTurns[completedTurns.length - 1];
    const contextFileIds = (lastTurn?.response?.items || []).map((i) => i.id);

    const turnId = `turn-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    onTurnsChange((prev) => [...prev, { id: turnId, query: q, loading: true }]);
    setInput("");

    try {
      const res = await fetch("/api/drive/ai-search", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query: q, history, contextFileIds }),
      });
      const data = await res.json();
      if (!res.ok) {
        onTurnsChange((prev) =>
          prev.map((t) =>
            t.id === turnId
              ? {
                  ...t,
                  loading: false,
                  needsConfig: data.code === "AI_NOT_CONFIGURED",
                  error: data.error || "Không thể gọi AI lúc này.",
                }
              : t
          )
        );
      } else {
        onTurnsChange((prev) =>
          prev.map((t) =>
            t.id === turnId
              ? { ...t, loading: false, response: data as AiSearchResponse }
              : t
          )
        );
      }
    } catch {
      onTurnsChange((prev) =>
        prev.map((t) =>
          t.id === turnId
            ? {
                ...t,
                loading: false,
                error: "Lỗi kết nối máy chủ khi tìm kiếm bằng AI.",
              }
            : t
        )
      );
    }
  };

  useEffect(() => {
    if (
      externalQuery &&
      externalQuery.id !== lastExternalIdRef.current &&
      externalQuery.text.trim()
    ) {
      lastExternalIdRef.current = externalQuery.id;
      submitQuery(externalQuery.text);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [externalQuery]);

  useEffect(() => {
    if (open) {
      scrollEndRef.current?.scrollIntoView({ behavior: "smooth" });
    }
  }, [turns, open]);

  useEffect(() => {
    if (open) {
      setTimeout(() => inputRef.current?.focus(), 60);
    }
  }, [open]);

  if (!open) return null;

  const isBusy = turns.some((t) => t.loading);
  const providerLabel = aiConfig?.configured
    ? `${
        aiConfig.provider === "gemini"
          ? "Gemini"
          : aiConfig.provider === "openai"
            ? "OpenAI"
            : "Ollama"
      } · ${aiConfig.activeModel}`
    : "Chưa cấu hình AI";

  return (
    <aside className="animate-drawer-enter flex h-full w-full max-w-[400px] shrink-0 flex-col border-l border-[#E7E6E2] bg-white lg:w-[390px]">
      {/* Header */}
      <div className="flex items-center justify-between gap-2 border-b border-[#E7E6E2] px-4 py-3.5">
        <div className="flex min-w-0 items-center gap-2.5">
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-indigo-50 text-indigo-600">
            <Sparkles className="h-4 w-4" />
          </div>
          <div className="min-w-0">
            <h2 className="text-[14px] font-semibold text-[#18181B]">
              Trợ lý AI Drive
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
                disabled={syncingIndex}
                title="Đồng bộ toàn bộ Vector Index lên Supabase pgvector"
                aria-label="Đồng bộ AI Vector Index"
                className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg text-[#71717A] transition-colors hover:bg-zinc-100 hover:text-[#18181B] disabled:opacity-50"
              >
                {syncingIndex ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-indigo-600" />
                ) : (
                  <Database className="h-3.5 w-3.5" />
                )}
              </button>
            </>
          )}
          {turns.length > 0 && (
            <button
              type="button"
              onClick={() => {
                onTurnsChange([]);
                onClearHistory?.();
              }}
              title="Cuộc hội thoại mới (xóa lịch sử)"
              aria-label="Cuộc hội thoại mới"
              className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg text-[#71717A] transition-colors hover:bg-zinc-100 hover:text-[#18181B]"
            >
              <RotateCcw className="h-3.5 w-3.5" />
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

      {/* Scrollable Conversation Area */}
      <div className="flex-1 space-y-4 overflow-y-auto px-4 py-4">
        {syncNotice && (
          <div className="flex items-center justify-between gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-[12px] text-emerald-800">
            <span>{syncNotice}</span>
            <button
              type="button"
              onClick={() => setSyncNotice(null)}
              className="cursor-pointer text-emerald-700 hover:text-emerald-950"
            >
              <X className="h-3.5 w-3.5" />
            </button>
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

        {turns.length === 0 ? (
          <div className="space-y-3 pt-2">
            <p className="text-[13px] leading-relaxed text-[#52525B]">
              Hỏi bất cứ điều gì về tệp trên{" "}
              <strong className="font-semibold text-[#18181B]">
                {mode === "google" ? "Google Drive của bạn" : "Demo Workspace"}
              </strong>
              . Bạn có thể hỏi nhiều câu liên tiếp và bấm thẳng vào tệp để xem trước.
            </p>
            <div className="space-y-1.5 pt-1">
              <div className="text-[11.5px] font-medium text-[#71717A]">
                Gợi ý phù hợp với Drive hiện tại
              </div>
              {dynamicPrompts.map((prompt) => (
                <button
                  key={prompt}
                  type="button"
                  onClick={() => submitQuery(prompt)}
                  className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-xl border border-[#E7E6E2] bg-[#FAF9F7] px-3 py-2.5 text-left text-[12.5px] text-[#27272A] transition-[background-color,border-color] duration-150 hover:border-indigo-300 hover:bg-indigo-50/40"
                >
                  <span className="leading-snug">{prompt}</span>
                  <ArrowRight className="h-3.5 w-3.5 shrink-0 text-[#A1A1AA]" />
                </button>
              ))}
            </div>
          </div>
        ) : (
          turns.map((turn) => (
            <div key={turn.id} className="space-y-2.5">
              {/* User Question Bubble */}
              <div className="flex justify-end">
                <div className="max-w-[88%] rounded-2xl rounded-br-md bg-[#18181B] px-3.5 py-2 text-[13px] leading-relaxed text-white">
                  {turn.query}
                </div>
              </div>

              {/* AI Loading State */}
              {turn.loading && (
                <div className="flex items-center gap-2.5 rounded-xl border border-[#E7E6E2] bg-[#FAF9F7] px-3.5 py-3 text-[12.5px] text-[#52525B]">
                  <Loader2 className="h-4 w-4 shrink-0 animate-spin text-indigo-600" />
                  <span>Đang phân tích ngữ nghĩa và tìm tệp...</span>
                </div>
              )}

              {/* AI Error */}
              {turn.error && (
                <div className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-[12.5px] text-rose-700">
                  <div>{turn.error}</div>
                  {turn.needsConfig && (
                    <button
                      type="button"
                      onClick={onOpenAiSettings}
                      className="mt-2 inline-flex cursor-pointer items-center gap-1 rounded-md bg-rose-700 px-2.5 py-1 text-[11.5px] font-medium text-white hover:bg-rose-800"
                    >
                      Mở Cài đặt AI
                    </button>
                  )}
                </div>
              )}

              {/* AI Response */}
              {turn.response && (
                <div className="space-y-2 rounded-xl border border-[#E7E6E2] bg-[#FAF9F7] p-3">
                  {turn.response.answer ? (
                    <p className="whitespace-pre-line text-[13px] leading-relaxed text-[#18181B]">
                      {turn.response.answer}
                    </p>
                  ) : (
                    <p className="text-[12.5px] leading-relaxed text-[#3F3F46]">
                      {turn.response.explanation}
                    </p>
                  )}

                  {turn.response.items.length > 0 && (
                    <div className="space-y-1.5 pt-1">
                      {turn.response.items.map((item) => (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => onSelectMatch(item)}
                          className="group flex w-full cursor-pointer items-center justify-between gap-2.5 rounded-lg border border-[#E7E6E2] bg-white p-2 text-left transition-[border-color,background-color] duration-150 hover:border-blue-300 hover:bg-blue-50/30"
                        >
                          <div className="flex min-w-0 items-center gap-2.5">
                            <FileIcon item={item} size="sm" />
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5">
                                <span className="truncate text-[12.5px] font-semibold text-[#18181B]">
                                  {item.name}
                                </span>
                                <span className="shrink-0 rounded bg-indigo-50 px-1.5 py-0.5 font-mono text-[10px] font-semibold tabular-nums text-indigo-700">
                                  {item.relevanceScore}%
                                </span>
                              </div>
                              <p className="mt-0.5 truncate text-[11.5px] text-[#71717A]">
                                {item.matchReason}
                              </p>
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

                  <div className="flex items-center justify-between pt-1 text-[10.5px] text-[#71717A]">
                    <span className="truncate">
                      Đã quét {turn.response.totalScanned ?? turn.response.items.length} tệp ·{" "}
                      {turn.response.usedPgVector
                        ? "pgvector HNSW + LLM"
                        : turn.response.usedEmbeddings
                          ? "Vector Embeddings + LLM"
                          : "LLM Semantic Search"}
                    </span>
                    <span className="shrink-0 font-mono">
                      {turn.response.model}
                    </span>
                  </div>
                </div>
              )}
            </div>
          ))
        )}
        <div ref={scrollEndRef} />
      </div>

      {/* Bottom Follow-up Composer */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          submitQuery(input);
        }}
        className="border-t border-[#E7E6E2] bg-white p-3"
      >
        <div className="flex items-center gap-2 rounded-xl border border-[#E7E6E2] bg-[#FAF9F7] px-3 py-2 focus-within:border-[#2563EB] focus-within:bg-white focus-within:ring-2 focus-within:ring-blue-500/15">
          <input
            ref={inputRef}
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="Hỏi tiếp hoặc mô tả tệp cần tìm..."
            className="w-full bg-transparent text-[13px] text-[#18181B] placeholder:text-[#A1A1AA] focus:outline-none"
          />
          <button
            type="submit"
            disabled={isBusy || !input.trim()}
            aria-label="Gửi câu hỏi AI"
            className="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-lg bg-[#2563EB] text-white transition-[background-color,transform] duration-150 hover:bg-[#1D4ED8] active:scale-[0.95] disabled:opacity-40"
          >
            <SendHorizontal className="h-3.5 w-3.5" />
          </button>
        </div>
      </form>
    </aside>
  );
}
