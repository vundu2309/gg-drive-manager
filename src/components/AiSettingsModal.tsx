"use client";

import { useState } from "react";
import {
  CheckCircle2,
  Cpu,
  KeyRound,
  Loader2,
  RefreshCw,
  Server,
  Sparkles,
  X,
  AlertCircle,
} from "lucide-react";
import type { AiConfigPublic, AiProviderId } from "@/types/drive";

interface AiSettingsModalProps {
  open: boolean;
  onClose: () => void;
  config: AiConfigPublic | null;
  onSaved: (updated: AiConfigPublic) => void;
}

const PROVIDERS: Array<{
  id: Exclude<AiProviderId, "none">;
  label: string;
  subtitle: string;
  icon: typeof Sparkles;
}> = [
  {
    id: "gemini",
    label: "Gemini API",
    subtitle: "Google AI • Free tier",
    icon: Sparkles,
  },
  {
    id: "openai",
    label: "OpenAI API",
    subtitle: "GPT-4o mini + Embeddings",
    icon: KeyRound,
  },
  {
    id: "ollama",
    label: "Ollama Local",
    subtitle: "Chạy miễn phí trên máy",
    icon: Cpu,
  },
];

export function AiSettingsModal({
  open,
  onClose,
  config,
  onSaved,
}: AiSettingsModalProps) {
  if (!open) return null;
  return (
    <AiSettingsModalInner
      key={`${config?.provider || "none"}:${config?.activeModel || ""}`}
      onClose={onClose}
      config={config}
      onSaved={onSaved}
    />
  );
}

function AiSettingsModalInner({
  onClose,
  config,
  onSaved,
}: Omit<AiSettingsModalProps, "open">) {
  const [provider, setProvider] = useState<Exclude<AiProviderId, "none">>(
    config && config.provider !== "none" ? config.provider : "gemini"
  );
  const [geminiApiKey, setGeminiApiKey] = useState("");
  const [geminiModel, setGeminiModel] = useState(
    !config?.geminiModel || config.geminiModel === "gemini-2.5-flash"
      ? "gemini-3.5-flash-lite"
      : config.geminiModel
  );
  const [openAiApiKey, setOpenAiApiKey] = useState("");
  const [openAiBaseUrl, setOpenAiBaseUrl] = useState(
    config?.openAiBaseUrl || "https://api.openai.com/v1"
  );
  const [openAiModel, setOpenAiModel] = useState(
    config?.openAiModel || "gpt-4o-mini"
  );
  const [ollamaBaseUrl, setOllamaBaseUrl] = useState(
    config?.ollamaBaseUrl || "http://localhost:11434"
  );
  const [ollamaModel, setOllamaModel] = useState(
    config?.ollamaModel || "qwen2.5:7b"
  );
  const [ollamaEmbedModel, setOllamaEmbedModel] = useState(
    config?.ollamaEmbedModel || "nomic-embed-text"
  );
  const [voyageApiKey, setVoyageApiKey] = useState("");
  const [voyageEmbedModel, setVoyageEmbedModel] = useState(
    config?.voyageEmbedModel || "voyage-multimodal-3.5"
  );
  const [voyageRerankModel, setVoyageRerankModel] = useState(
    config?.voyageRerankModel || "rerank-3-lite"
  );
  const [useVoyageRerank, setUseVoyageRerank] = useState(
    config?.useVoyageRerank ?? true
  );
  const [testingVoyage, setTestingVoyage] = useState(false);
  const [ollamaModels, setOllamaModels] = useState<string[]>([]);

  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testStatus, setTestStatus] = useState<{
    ok: boolean;
    message: string;
    latencyMs?: number;
  } | null>(null);

  async function handleTest() {
    setTesting(true);
    setTestStatus(null);
    try {
      const res = await fetch("/api/ai/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider,
          geminiApiKey: geminiApiKey || undefined,
          geminiModel,
          openAiApiKey: openAiApiKey || undefined,
          openAiBaseUrl: openAiBaseUrl || undefined,
          openAiModel,
          ollamaBaseUrl,
          ollamaModel,
        }),
      });
      const data = await res.json();
      if (data.ok) {
        if (Array.isArray(data.models)) {
          setOllamaModels(data.models);
          if (data.models.length > 0 && !data.models.includes(ollamaModel)) {
            const chatCandidate =
              data.models.find((m: string) => !m.includes("embed")) ||
              data.models[0];
            setOllamaModel(chatCandidate);
          }
        }
        setTestStatus({
          ok: true,
          message: data.message || "Kết nối thành công!",
          latencyMs: data.latencyMs,
        });
      } else {
        setTestStatus({
          ok: false,
          message: data.error || "Không thể kết nối AI provider.",
        });
      }
    } catch {
      setTestStatus({
        ok: false,
        message: "Lỗi mạng khi kiểm tra kết nối AI.",
      });
    } finally {
      setTesting(false);
    }
  }

  async function handleTestVoyage() {
    setTestingVoyage(true);
    setTestStatus(null);
    try {
      const res = await fetch("/api/ai/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider: "voyage",
          voyageApiKey: voyageApiKey || undefined,
          voyageEmbedModel,
        }),
      });
      const data = await res.json();
      setTestStatus({
        ok: Boolean(data.ok),
        message: data.ok
          ? data.message || "Kết nối Voyage AI thành công!"
          : data.error || "Không thể kết nối Voyage AI.",
        latencyMs: data.latencyMs,
      });
    } catch {
      setTestStatus({
        ok: false,
        message: "Lỗi mạng khi kiểm tra kết nối Voyage AI.",
      });
    } finally {
      setTestingVoyage(false);
    }
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      const res = await fetch("/api/ai/config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider,
          geminiApiKey: geminiApiKey || undefined,
          geminiModel,
          openAiApiKey: openAiApiKey || undefined,
          openAiBaseUrl: openAiBaseUrl || undefined,
          openAiModel,
          ...(voyageApiKey ? { voyageApiKey } : {}),
          voyageEmbedModel,
          voyageRerankModel,
          useVoyageRerank,
          ollamaBaseUrl,
          ollamaModel,
          ollamaEmbedModel,
        }),
      });
      if (!res.ok) throw new Error("save_failed");
      const updated = (await res.json()) as AiConfigPublic;
      onSaved(updated);
      onClose();
    } catch {
      setTestStatus({ ok: false, message: "Không thể lưu cấu hình AI." });
    } finally {
      setSaving(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 px-4 backdrop-blur-[2px]"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div className="animate-modal-enter max-h-[90dvh] w-full max-w-xl overflow-y-auto rounded-2xl border border-[#E7E6E2] bg-white shadow-2xl">
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-[#E7E6E2] px-6 py-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600">
              <Sparkles className="h-4 w-4" />
            </div>
            <div>
              <h3 className="text-[15.5px] font-semibold text-[#18181B]">
                Cài đặt AI Tìm kiếm (Vector Embeddings + LLM RAG)
              </h3>
              <p className="text-[12.5px] text-[#71717A]">
                Chọn mô hình AI thật để hiểu ngữ nghĩa và đọc nội dung tệp của bạn
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Đóng"
            className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg text-[#71717A] hover:bg-zinc-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSave} className="space-y-5 p-6">
          {/* Provider Selector */}
          <div className="grid grid-cols-3 gap-2.5">
            {PROVIDERS.map((p) => {
              const Icon = p.icon;
              const active = provider === p.id;
              return (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => {
                    setProvider(p.id);
                    setTestStatus(null);
                  }}
                  className={`flex cursor-pointer flex-col items-start rounded-xl border p-3 text-left transition-[border-color,background-color,box-shadow] duration-150 ${
                    active
                      ? "border-[#2563EB] bg-blue-50/45 ring-2 ring-blue-500/15"
                      : "border-[#E7E6E2] bg-white hover:border-zinc-300 hover:bg-[#FAF9F7]"
                  }`}
                >
                  <Icon
                    className={`h-4 w-4 ${
                      active ? "text-[#2563EB]" : "text-[#71717A]"
                    }`}
                  />
                  <div className="mt-2 text-[13px] font-semibold text-[#18181B]">
                    {p.label}
                  </div>
                  <div className="mt-0.5 text-[11px] text-[#71717A]">
                    {p.subtitle}
                  </div>
                </button>
              );
            })}
          </div>

          {/* Provider-specific fields */}
          {provider === "gemini" && (
            <div className="space-y-3.5">
              <div>
                <div className="mb-1.5 flex items-center justify-between">
                  <label className="text-[12.5px] font-medium text-[#18181B]">
                    Gemini API Key
                  </label>
                  {config?.hasGeminiKey && (
                    <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-700">
                      Đã lưu key
                    </span>
                  )}
                </div>
                <input
                  type="password"
                  value={geminiApiKey}
                  onChange={(e) => setGeminiApiKey(e.target.value)}
                  placeholder={
                    config?.hasGeminiKey
                      ? "•••••••••••••••••••• (để trống để giữ key cũ)"
                      : "AIzaSy..."
                  }
                  className="w-full rounded-xl border border-[#E7E6E2] bg-[#FAF9F7] px-3.5 py-2.5 font-mono text-[13px] text-[#18181B] focus:border-[#2563EB] focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/15"
                />
                <p className="mt-1 text-[11.5px] text-[#71717A]">
                  Lấy key miễn phí tại{" "}
                  <a
                    href="https://aistudio.google.com/apikey"
                    target="_blank"
                    rel="noreferrer"
                    className="font-medium text-[#2563EB] underline underline-offset-2"
                  >
                    Google AI Studio
                  </a>
                  . Embeddings dùng <code className="font-mono">gemini-embedding-001</code>.
                </p>
              </div>
              <div>
                <label className="mb-1.5 block text-[12.5px] font-medium text-[#18181B]">
                  Model suy luận (LLM)
                </label>
                <select
                  value={geminiModel}
                  onChange={(e) => setGeminiModel(e.target.value)}
                  className="w-full rounded-xl border border-[#E7E6E2] bg-[#FAF9F7] px-3.5 py-2.5 text-[13.5px] text-[#18181B] focus:border-[#2563EB] focus:bg-white focus:outline-none"
                >
                  <option value="gemini-3.5-flash-lite">gemini-3.5-flash-lite (Mới nhất, khuyến nghị)</option>
                  <option value="gemini-3.5-flash">gemini-3.5-flash</option>
                  <option value="gemini-3.5-pro">gemini-3.5-pro (Suy luận sâu)</option>
                  <option value="gemini-2.5-pro">gemini-2.5-pro</option>
                </select>
              </div>
            </div>
          )}

          {provider === "openai" && (
            <div className="space-y-3.5">
              <div>
                <label className="mb-1.5 block text-[12.5px] font-medium text-[#18181B]">
                  Base URL (OpenAI / OpenRouter / Alibaba Model Studio / tự host)
                </label>
                <input
                  type="text"
                  value={openAiBaseUrl}
                  onChange={(e) => setOpenAiBaseUrl(e.target.value)}
                  placeholder="https://api.openai.com/v1"
                  className="w-full rounded-xl border border-[#E7E6E2] bg-[#FAF9F7] px-3.5 py-2.5 font-mono text-[12.5px] text-[#18181B] focus:border-[#2563EB] focus:bg-white focus:outline-none"
                />
              </div>
              <div>
                <div className="mb-1.5 flex items-center justify-between">
                  <label className="text-[12.5px] font-medium text-[#18181B]">
                    API Key
                  </label>
                  {config?.hasOpenAiKey && (
                    <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-700">
                      Đã lưu key
                    </span>
                  )}
                </div>
                <input
                  type="password"
                  value={openAiApiKey}
                  onChange={(e) => setOpenAiApiKey(e.target.value)}
                  placeholder={
                    config?.hasOpenAiKey
                      ? "•••••••••••••••••••• (để trống để giữ key cũ)"
                      : "sk-..."
                  }
                  className="w-full rounded-xl border border-[#E7E6E2] bg-[#FAF9F7] px-3.5 py-2.5 font-mono text-[13px] text-[#18181B] focus:border-[#2563EB] focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/15"
                />
              </div>
              <div>
                <label className="mb-1.5 block text-[12.5px] font-medium text-[#18181B]">
                  Tên Model (Chat / Vision)
                </label>
                <input
                  type="text"
                  value={openAiModel}
                  onChange={(e) => setOpenAiModel(e.target.value)}
                  placeholder="gpt-4o-mini hoặc qwen-vl-plus"
                  className="w-full rounded-xl border border-[#E7E6E2] bg-[#FAF9F7] px-3.5 py-2.5 font-mono text-[13px] text-[#18181B] focus:border-[#2563EB] focus:bg-white focus:outline-none"
                />
                <p className="mt-1 text-[11.5px] text-[#71717A]">
                  Hỗ trợ OpenAI (<code className="font-mono">gpt-4o-mini</code>), Alibaba Model Studio (<code className="font-mono">https://dashscope-intl.aliyuncs.com/compatible-mode/v1</code>), OpenRouter hoặc server vLLM/LM Studio tự host.
                </p>
              </div>
            </div>
          )}

          {provider === "ollama" && (
            <div className="space-y-3.5">
              <div>
                <label className="mb-1.5 block text-[12.5px] font-medium text-[#18181B]">
                  Ollama Server URL
                </label>
                <div className="flex gap-2">
                  <div className="relative flex-1">
                    <Server className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-[#A1A1AA]" />
                    <input
                      type="text"
                      value={ollamaBaseUrl}
                      onChange={(e) => setOllamaBaseUrl(e.target.value)}
                      placeholder="http://localhost:11434"
                      className="w-full rounded-xl border border-[#E7E6E2] bg-[#FAF9F7] py-2.5 pl-9 pr-3 font-mono text-[13px] text-[#18181B] focus:border-[#2563EB] focus:bg-white focus:outline-none"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={handleTest}
                    disabled={testing}
                    className="flex shrink-0 cursor-pointer items-center gap-1.5 rounded-xl border border-[#E7E6E2] bg-white px-3 py-2 text-[12.5px] font-medium text-[#18181B] hover:bg-zinc-50 disabled:opacity-50"
                  >
                    <RefreshCw
                      className={`h-3.5 w-3.5 ${testing ? "animate-spin" : ""}`}
                    />
                    Quét model
                  </button>
                </div>
              </div>

              {ollamaModels.length > 0 && (
                <div>
                  <div className="mb-1.5 text-[11.5px] font-medium text-[#71717A]">
                    Model đã cài trên máy (nhấn để chọn):
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {ollamaModels.map((m) => (
                      <button
                        key={m}
                        type="button"
                        onClick={() =>
                          m.includes("embed")
                            ? setOllamaEmbedModel(m)
                            : setOllamaModel(m)
                        }
                        className={`cursor-pointer rounded-lg border px-2.5 py-1 font-mono text-[11.5px] transition-colors ${
                          m === ollamaModel || m === ollamaEmbedModel
                            ? "border-[#2563EB] bg-blue-50 text-[#2563EB]"
                            : "border-[#E7E6E2] bg-[#FAF9F7] text-[#3F3F46] hover:bg-zinc-100"
                        }`}
                      >
                        {m}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1.5 block text-[12.5px] font-medium text-[#18181B]">
                    Chat Model (LLM)
                  </label>
                  <input
                    type="text"
                    value={ollamaModel}
                    onChange={(e) => setOllamaModel(e.target.value)}
                    placeholder="qwen2.5:7b"
                    className="w-full rounded-xl border border-[#E7E6E2] bg-[#FAF9F7] px-3 py-2 font-mono text-[13px] text-[#18181B] focus:border-[#2563EB] focus:bg-white focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1.5 block text-[12.5px] font-medium text-[#18181B]">
                    Embedding Model (tùy chọn)
                  </label>
                  <input
                    type="text"
                    value={ollamaEmbedModel}
                    onChange={(e) => setOllamaEmbedModel(e.target.value)}
                    placeholder="nomic-embed-text"
                    className="w-full rounded-xl border border-[#E7E6E2] bg-[#FAF9F7] px-3 py-2 font-mono text-[13px] text-[#18181B] focus:border-[#2563EB] focus:bg-white focus:outline-none"
                  />
                </div>
              </div>
              <p className="text-[11.5px] text-[#71717A]">
                Chạy hoàn toàn trên máy, dữ liệu không rời khỏi máy bạn. Gợi ý:{" "}
                <code className="font-mono">ollama pull qwen2.5:7b</code> và{" "}
                <code className="font-mono">ollama pull nomic-embed-text</code>.
              </p>
            </div>
          )}

          {/* Voyage AI Dedicated Embedding & Rerank Section */}
          <div className="space-y-3 rounded-xl border border-indigo-200/70 bg-indigo-50/35 p-4">
            <div className="flex items-start justify-between gap-2">
              <div>
                <div className="flex items-center gap-2">
                  <span className="text-[13px] font-semibold text-[#18181B]">
                    Voyage AI (Embedding 1024-dim + Rerank)
                  </span>
                  {config?.hasVoyageKey && (
                    <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[10.5px] font-medium text-emerald-700">
                      Đang hoạt động
                    </span>
                  )}
                </div>
                <p className="mt-0.5 text-[11.5px] text-[#52525B]">
                  Ưu tiên dùng Voyage AI cho tìm kiếm vector & xếp hạng lại kết quả (Rerank), kết hợp với Chat LLM ở trên.
                </p>
              </div>
              <button
                type="button"
                onClick={handleTestVoyage}
                disabled={testingVoyage}
                className="flex shrink-0 cursor-pointer items-center gap-1 rounded-lg border border-indigo-200 bg-white px-2.5 py-1.5 text-[11.5px] font-medium text-indigo-700 hover:bg-indigo-50 disabled:opacity-50"
              >
                {testingVoyage && <Loader2 className="h-3 w-3 animate-spin" />}
                Test Voyage
              </button>
            </div>

            <div>
              <label className="mb-1 block text-[12px] font-medium text-[#18181B]">
                Voyage API Key
              </label>
              <input
                type="password"
                value={voyageApiKey}
                onChange={(e) => setVoyageApiKey(e.target.value)}
                placeholder={
                  config?.hasVoyageKey
                    ? "•••••••••••••••• (để trống nếu giữ key cũ)"
                    : "pa-..."
                }
                className="w-full rounded-xl border border-[#E7E6E2] bg-white px-3 py-2 font-mono text-[13px] text-[#18181B] focus:border-[#2563EB] focus:outline-none"
              />
            </div>

            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-[12px] font-medium text-[#18181B]">
                  Embedding Model
                </label>
                <select
                  value={voyageEmbedModel}
                  onChange={(e) => setVoyageEmbedModel(e.target.value)}
                  className="w-full rounded-xl border border-[#E7E6E2] bg-white px-3 py-2 text-[12.5px] text-[#18181B] focus:border-[#2563EB] focus:outline-none"
                >
                  <option value="voyage-multimodal-3.5">
                    voyage-multimodal-3.5 (Ảnh/Video + Văn bản)
                  </option>
                  <option value="voyage-4-lite">voyage-4-lite (Nhanh, tiết kiệm)</option>
                  <option value="voyage-4">voyage-4 (Cân bằng)</option>
                  <option value="voyage-4-large">voyage-4-large (Chính xác nhất)</option>
                  <option value="voyage-3.5">voyage-3.5</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block text-[12px] font-medium text-[#18181B]">
                  Rerank Model
                </label>
                <select
                  value={voyageRerankModel}
                  onChange={(e) => setVoyageRerankModel(e.target.value)}
                  disabled={!useVoyageRerank}
                  className="w-full rounded-xl border border-[#E7E6E2] bg-white px-3 py-2 text-[12.5px] text-[#18181B] focus:border-[#2563EB] focus:outline-none disabled:opacity-50"
                >
                  <option value="rerank-3-lite">rerank-3-lite (Mới nhất · Nhanh)</option>
                  <option value="rerank-3">rerank-3 (Mới nhất · Chính xác nhất)</option>
                  <option value="rerank-2.5-lite">rerank-2.5-lite (Cũ · Nhanh)</option>
                  <option value="rerank-2.5">rerank-2.5 (Cũ · Độ chính xác cao)</option>
                  <option value="rerank-3-lite">rerank-3-lite</option>
                  <option value="rerank-3">rerank-3</option>
                </select>
              </div>
            </div>

            <label className="flex cursor-pointer items-center gap-2 text-[12px] text-[#3F3F46]">
              <input
                type="checkbox"
                checked={useVoyageRerank}
                onChange={(e) => setUseVoyageRerank(e.target.checked)}
                className="h-3.5 w-3.5 rounded border-zinc-300 accent-[#2563EB]"
              />
              <span>
                Bật Voyage Rerank (lọc & xếp hạng lại kết quả tìm kiếm bằng cross-encoder)
              </span>
            </label>
          </div>

          {/* Test Result Banner */}
          {testStatus && (
            <div
              className={`flex items-start gap-2.5 rounded-xl border px-3.5 py-2.5 text-[12.5px] ${
                testStatus.ok
                  ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                  : "border-rose-200 bg-rose-50 text-rose-700"
              }`}
            >
              {testStatus.ok ? (
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
              ) : (
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
              )}
              <div className="flex-1">
                <span>{testStatus.message}</span>
                {testStatus.latencyMs && (
                  <span className="ml-2 font-mono text-[11px] opacity-75">
                    ({testStatus.latencyMs}ms)
                  </span>
                )}
              </div>
            </div>
          )}

          {/* Footer Buttons */}
          <div className="flex items-center justify-between gap-2 border-t border-[#F2F1ED] pt-4">
            <button
              type="button"
              onClick={handleTest}
              disabled={testing}
              className="flex cursor-pointer items-center gap-1.5 rounded-lg border border-[#E7E6E2] bg-white px-3.5 py-2 text-[13px] font-medium text-[#18181B] transition-[background-color] hover:bg-zinc-50 disabled:opacity-50"
            >
              {testing && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              Kiểm tra kết nối
            </button>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={onClose}
                className="cursor-pointer rounded-lg border border-[#E7E6E2] px-3.5 py-2 text-[13px] font-medium text-[#52525B] hover:bg-zinc-50"
              >
                Hủy
              </button>
              <button
                type="submit"
                disabled={saving}
                className="cursor-pointer rounded-lg bg-[#2563EB] px-4 py-2 text-[13px] font-medium text-white transition-[background-color,transform] duration-150 hover:bg-[#1D4ED8] active:scale-[0.97] disabled:opacity-50"
              >
                {saving ? "Đang lưu..." : "Lưu cấu hình AI"}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
