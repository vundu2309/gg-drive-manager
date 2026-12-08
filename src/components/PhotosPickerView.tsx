"use client";

import { useEffect, useRef, useState } from "react";
import {
  CheckCircle2,
  CloudUpload,
  ExternalLink,
  EyeOff,
  Film,
  Image as ImageIcon,
  Loader2,
  RefreshCw,
  ShieldAlert,
} from "lucide-react";
import { formatRelativeDate } from "@/lib/format";
import type { PhotoPickerSession, PickedPhotoItem } from "@/types/drive";

interface PhotosPickerViewProps {
  isGoogleAuthenticated: boolean;
  safeMode: boolean;
  onConnectGoogle: () => void;
  onSavedToDrive: (filename: string) => void;
  onNotify: (text: string, tone?: "default" | "error") => void;
}

export function PhotosPickerView({
  isGoogleAuthenticated,
  safeMode,
  onConnectGoogle,
  onSavedToDrive,
  onNotify,
}: PhotosPickerViewProps) {
  const [session, setSession] = useState<PhotoPickerSession | null>(null);
  const [items, setItems] = useState<PickedPhotoItem[]>([]);
  const [creating, setCreating] = useState(false);
  const [polling, setPolling] = useState(false);
  const [savingIds, setSavingIds] = useState<Record<string, boolean>>({});
  const [savingAll, setSavingAll] = useState(false);
  const [saveProgress, setSaveProgress] = useState<{
    done: number;
    total: number;
  } | null>(null);
  const [scopeError, setScopeError] = useState<string | null>(null);
  const pollTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    return () => {
      if (pollTimerRef.current) clearInterval(pollTimerRef.current);
    };
  }, []);

  function stopPolling() {
    if (pollTimerRef.current) {
      clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
    setPolling(false);
  }

  async function handleStartPicker() {
    setCreating(true);
    setScopeError(null);
    stopPolling();

    try {
      const res = await fetch("/api/photos/session", { method: "POST" });
      const data = await res.json();

      if (!res.ok) {
        if (data.code === "PHOTOS_SCOPE_MISSING") {
          setScopeError(data.error);
        } else {
          onNotify(data.error || "Không thể mở Google Photos Picker.", "error");
        }
        return;
      }

      const created = data as PhotoPickerSession;
      setSession(created);
      setPolling(true);

      // Open Google-hosted Picker UI in a new tab
      window.open(created.pickerUri, "_blank", "noopener,noreferrer");

      // Poll until user finishes selecting media items
      pollTimerRef.current = setInterval(async () => {
        try {
          const pollRes = await fetch(
            `/api/photos/session?sessionId=${encodeURIComponent(created.id)}`
          );
          if (!pollRes.ok) return;
          const pollData = (await pollRes.json()) as {
            session: PhotoPickerSession;
            items: PickedPhotoItem[];
          };

          if (pollData.session.mediaItemsSet) {
            stopPolling();
            setItems(pollData.items || []);
            onNotify(
              `Đã nhận ${pollData.items.length} mục từ Google Photos`
            );
          }
        } catch {
          // Keep polling on transient network errors
        }
      }, created.pollIntervalMs || 3000);
    } catch {
      onNotify("Lỗi kết nối khi khởi tạo Google Photos Picker.", "error");
    } finally {
      setCreating(false);
    }
  }

  async function handleSaveItem(item: PickedPhotoItem) {
    if (item.savedToDriveId || savingIds[item.id]) return;
    setSavingIds((prev) => ({ ...prev, [item.id]: true }));
    try {
      const res = await fetch("/api/photos/save-to-drive", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          baseUrl: item.baseUrl,
          filename: item.filename,
          mimeType: item.mimeType,
          type: item.type,
          parentId: "root",
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        onNotify(data.error || `Không thể lưu "${item.filename}"`, "error");
        return;
      }
      setItems((prev) =>
        prev.map((i) =>
          i.id === item.id ? { ...i, savedToDriveId: data.item?.id || "saved" } : i
        )
      );
      onSavedToDrive(item.filename);
    } catch {
      onNotify(`Lỗi mạng khi lưu "${item.filename}"`, "error");
    } finally {
      setSavingIds((prev) => ({ ...prev, [item.id]: false }));
    }
  }

  async function handleSaveAll() {
    const unsaved = items.filter((i) => !i.savedToDriveId);
    if (unsaved.length === 0) return;
    setSavingAll(true);
    setSaveProgress({ done: 0, total: unsaved.length });
    try {
      let done = 0;
      for (const item of unsaved) {
        await handleSaveItem(item);
        done++;
        setSaveProgress({ done, total: unsaved.length });
      }
    } finally {
      setSavingAll(false);
      setTimeout(() => setSaveProgress(null), 2400);
    }
  }

  if (!isGoogleAuthenticated) {
    return (
      <div className="flex flex-col items-center justify-center py-20 text-center">
        <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-sky-50 text-sky-600 ring-1 ring-inset ring-sky-200/70">
          <ImageIcon className="h-6 w-6" />
        </div>
        <h3 className="mt-4 text-[16px] font-semibold text-[#18181B]">
          Kết nối Google Account để dùng Google Photos Picker
        </h3>
        <p className="mt-1.5 max-w-md text-[13px] leading-relaxed text-[#71717A]">
          Đăng nhập tài khoản Google của bạn để chọn ảnh/video từ Google Photos và lưu trực tiếp sang Google Drive.
        </p>
        <button
          type="button"
          onClick={onConnectGoogle}
          className="mt-5 cursor-pointer rounded-xl bg-[#2563EB] px-4 py-2.5 text-[13.5px] font-medium text-white transition-[background-color,transform] duration-150 hover:bg-[#1D4ED8] active:scale-[0.97]"
        >
          Kết nối Google Account
        </button>
      </div>
    );
  }

  const unsavedCount = items.filter((i) => !i.savedToDriveId).length;

  return (
    <div className="space-y-5">
      {/* Batch Save Progress Bar */}
      {saveProgress && (
        <div className="rounded-xl border border-blue-200 bg-blue-50/70 px-4 py-3">
          <div className="flex items-center justify-between text-[12.5px] font-medium text-blue-900">
            <span>
              Đang lưu ảnh từ Google Photos sang Google Drive ({saveProgress.done}/
              {saveProgress.total})
            </span>
            <span className="font-mono text-[11.5px] font-semibold tabular-nums text-blue-700">
              {Math.round((saveProgress.done / Math.max(1, saveProgress.total)) * 100)}%
            </span>
          </div>
          <div
            role="progressbar"
            aria-valuenow={Math.round(
              (saveProgress.done / Math.max(1, saveProgress.total)) * 100
            )}
            aria-valuemin={0}
            aria-valuemax={100}
            className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-blue-200/70"
          >
            <div
              className="h-full rounded-full bg-[#2563EB] transition-[width] duration-200"
              style={{
                width: `${Math.max(
                  4,
                  Math.round((saveProgress.done / Math.max(1, saveProgress.total)) * 100)
                )}%`,
              }}
            />
          </div>
        </div>
      )}

      {/* Top Action Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#E7E6E2] bg-[#FAF9F7] p-4">
        <div className="min-w-0">
          <h2 className="text-[15px] font-semibold text-[#18181B]">
            Google Photos Picker
          </h2>
          <p className="mt-0.5 text-[12.5px] text-[#71717A]">
            Chọn ảnh/video riêng tư từ Google Photos để xem hoặc lưu vĩnh viễn vào Google Drive của bạn.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {unsavedCount > 0 && (
            <button
              type="button"
              onClick={handleSaveAll}
              disabled={savingAll}
              className="flex cursor-pointer items-center gap-1.5 rounded-xl border border-[#E7E6E2] bg-white px-3.5 py-2 text-[13px] font-medium text-[#18181B] transition-[background-color,transform] duration-150 hover:bg-zinc-50 active:scale-[0.97] disabled:opacity-50"
            >
              {savingAll ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <CloudUpload className="h-4 w-4 text-[#2563EB]" />
              )}
              Lưu tất cả vào Drive ({unsavedCount})
            </button>
          )}

          <button
            type="button"
            onClick={handleStartPicker}
            disabled={creating}
            className="flex cursor-pointer items-center gap-1.5 rounded-xl bg-[#2563EB] px-4 py-2 text-[13px] font-medium text-white transition-[background-color,transform] duration-150 hover:bg-[#1D4ED8] active:scale-[0.97] disabled:opacity-50"
          >
            {creating ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <ImageIcon className="h-4 w-4" />
            )}
            {items.length > 0
              ? "Chọn thêm từ Google Photos"
              : "Chọn ảnh từ Google Photos"}
          </button>
        </div>
      </div>

      {/* Scope / API Not Enabled Guidance */}
      {scopeError && (
        <div className="rounded-xl border border-amber-200 bg-amber-50/80 p-4">
          <div className="flex items-start gap-3">
            <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0 text-amber-600" />
            <div className="flex-1 text-[13px] text-amber-950">
              <div className="font-semibold">
                Cần bật Google Photos Picker API và cấp lại quyền
              </div>
              <p className="mt-1 leading-relaxed text-amber-900/85">
                {scopeError}
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                <a
                  href="https://console.cloud.google.com/apis/library/photospicker.googleapis.com"
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1.5 rounded-lg border border-amber-300 bg-white px-3 py-1.5 text-[12.5px] font-medium text-amber-950 hover:bg-amber-50"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                  1. Bật Photos Picker API
                </a>
                <button
                  type="button"
                  onClick={onConnectGoogle}
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-[#18181B] px-3 py-1.5 text-[12.5px] font-medium text-white hover:bg-zinc-800"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  2. Đăng nhập lại để cấp quyền
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Active Polling Banner */}
      {polling && session && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-blue-200 bg-blue-50/70 px-4 py-3 text-[13px] text-blue-950">
          <div className="flex items-center gap-2.5">
            <Loader2 className="h-4 w-4 shrink-0 animate-spin text-[#2563EB]" />
            <span>
              Đang chờ bạn chọn ảnh và bấm <strong>Done</strong> trên cửa sổ Google Photos...
            </span>
          </div>
          <div className="flex items-center gap-2">
            <a
              href={session.pickerUri}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 rounded-lg bg-white px-2.5 py-1 text-[12px] font-medium text-[#2563EB] ring-1 ring-blue-200 hover:bg-blue-50"
            >
              <ExternalLink className="h-3 w-3" />
              Mở lại cửa sổ chọn
            </a>
            <button
              type="button"
              onClick={stopPolling}
              className="cursor-pointer rounded-lg px-2.5 py-1 text-[12px] font-medium text-blue-800 hover:bg-blue-100"
            >
              Hủy
            </button>
          </div>
        </div>
      )}

      {/* Picked Photos Grid */}
      {items.length === 0 && !polling ? (
        <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-[#E7E6E2] py-16 text-center">
          <ImageIcon className="h-8 w-8 text-[#A1A1AA]" />
          <p className="mt-3 text-[14px] font-medium text-[#18181B]">
            Chưa có ảnh nào được chọn trong phiên này
          </p>
          <p className="mt-1 max-w-sm text-[12.5px] text-[#71717A]">
            Nhấn &ldquo;Chọn ảnh từ Google Photos&rdquo; để mở bộ chọn chính chủ của Google, chọn nhiều ảnh/video rồi lưu sang Google Drive chỉ bằng 1 chạm.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {items.map((item) => {
            const isSaving = Boolean(savingIds[item.id]);
            const isSaved = Boolean(item.savedToDriveId);
            const thumbSrc = `/api/photos/proxy?url=${encodeURIComponent(item.baseUrl)}&variant=thumb`;

            return (
              <div
                key={item.id}
                className="flex flex-col overflow-hidden rounded-xl border border-[#E7E6E2] bg-white"
              >
                <div className="relative flex h-40 items-center justify-center overflow-hidden border-b border-[#F2F1ED] bg-[#FAF9F7]">
                  {safeMode ? (
                    <div className="flex flex-col items-center gap-1.5 text-[#71717A]">
                      <EyeOff className="h-5 w-5" />
                      <span className="text-[11px] font-medium">
                        Đã ẩn xem trước (Safe Mode)
                      </span>
                    </div>
                  ) : (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={thumbSrc}
                      alt={item.filename}
                      className="h-full w-full object-cover"
                    />
                  )}
                  {item.type === "VIDEO" && (
                    <span className="absolute right-2 top-2 inline-flex items-center gap-1 rounded-md bg-black/70 px-1.5 py-0.5 text-[10.5px] font-medium text-white">
                      <Film className="h-3 w-3" />
                      Video
                    </span>
                  )}
                </div>

                <div className="flex flex-1 flex-col justify-between gap-3 p-3">
                  <div className="min-w-0">
                    <div className="truncate text-[13px] font-medium text-[#18181B]">
                      {item.filename}
                    </div>
                    <div className="mt-0.5 flex items-center gap-1.5 text-[11.5px] text-[#71717A]">
                      {item.width && item.height && (
                        <>
                          <span className="font-mono tabular-nums">
                            {item.width}×{item.height}
                          </span>
                          <span>·</span>
                        </>
                      )}
                      <span>{formatRelativeDate(item.createTime)}</span>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => handleSaveItem(item)}
                    disabled={isSaving || isSaved}
                    className={`flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-lg px-3 py-1.5 text-[12.5px] font-medium transition-[background-color,color,transform] duration-150 active:scale-[0.97] ${
                      isSaved
                        ? "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200"
                        : "bg-[#FAF9F7] text-[#18181B] ring-1 ring-[#E7E6E2] hover:bg-zinc-100"
                    }`}
                  >
                    {isSaving ? (
                      <>
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        Đang lưu...
                      </>
                    ) : isSaved ? (
                      <>
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        Đã lưu vào Drive
                      </>
                    ) : (
                      <>
                        <CloudUpload className="h-3.5 w-3.5 text-[#2563EB]" />
                        Lưu vào Google Drive
                      </>
                    )}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
