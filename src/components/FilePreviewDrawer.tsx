"use client";

import { useState } from "react";
import {
  ArrowLeft,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  FolderInput,
  Maximize2,
  Pencil,
  RotateCcw,
  ShieldCheck,
  Star,
  Trash2,
  X,
} from "lucide-react";
import { FileIcon } from "@/components/FileIcon";
import {
  formatBytes,
  formatRelativeDate,
  getFileKindLabel,
} from "@/lib/format";
import type { DriveItem } from "@/types/drive";

interface FilePreviewDrawerProps {
  item: DriveItem | null;
  mode: "google" | "demo";
  safeMode: boolean;
  isAdmin?: boolean;
  canReturnToAi?: boolean;
  onReturnToAi?: () => void;
  onClose: () => void;
  onDownload: (item: DriveItem) => void;
  onRename: (item: DriveItem) => void;
  onMove: (item: DriveItem) => void;
  onToggleStar: (item: DriveItem) => void;
  onTrash: (item: DriveItem) => void;
  onRestore: (item: DriveItem) => void;
  onDeletePermanent: (item: DriveItem) => void;
}

export function FilePreviewDrawer({
  item,
  mode,
  safeMode,
  isAdmin = true,
  canReturnToAi,
  onReturnToAi,
  onClose,
  onDownload,
  onRename,
  onMove,
  onToggleStar,
  onTrash,
  onRestore,
  onDeletePermanent,
}: FilePreviewDrawerProps) {
  const [fullscreenPreview, setFullscreenPreview] = useState(false);
  const [revealedItemId, setRevealedItemId] = useState<string | null>(null);

  if (!item) return null;

  const isPreviewBlocked = safeMode && revealedItemId !== item.id;
  const showFullscreen = fullscreenPreview && !isPreviewBlocked;

  const isImage = item.mimeType.startsWith("image/");
  const isGif =
    item.mimeType.toLowerCase() === "image/gif" ||
    item.name.toLowerCase().endsWith(".gif");
  const isGoogleLiveFile = mode === "google" && !item.isFolder && !item.trashed;
  const googleEmbedUrl = isGoogleLiveFile
    ? `https://drive.google.com/file/d/${item.id}/preview`
    : null;
  const gifSrc = isGif
    ? item.previewContent?.startsWith("data:")
      ? item.previewContent
      : isGoogleLiveFile
        ? `/api/drive/files/${encodeURIComponent(item.id)}/download?inline=1`
        : item.thumbnailLink
    : null;

  const imageSrc =
    isImage && item.previewContent?.startsWith("data:")
      ? item.previewContent
      : item.thumbnailLink;

  return (
    <>
      <aside className="animate-drawer-enter flex h-full w-full shrink-0 flex-col bg-white pb-[env(safe-area-inset-bottom)] lg:w-[390px] lg:border-l lg:border-[#E7E6E2]">
        {/* Optional Back to AI Thread bar */}
        {canReturnToAi && onReturnToAi && (
          <div className="border-b border-[#F2F1ED] bg-[#FAF9F7] px-4 py-2">
            <button
              type="button"
              onClick={onReturnToAi}
              className="inline-flex cursor-pointer items-center gap-1.5 text-[12px] font-medium text-indigo-700 hover:text-indigo-900"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              Quay lại cuộc hội thoại Trợ lý AI
            </button>
          </div>
        )}

        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-[#E7E6E2] px-5 py-4">
          <div className="flex min-w-0 items-center gap-3">
            <FileIcon item={item} size="md" />
            <div className="min-w-0">
              <h2 className="truncate text-[14.5px] font-semibold text-[#18181B]">
                {item.name}
              </h2>
              <p className="mt-0.5 text-[12px] text-[#71717A]">
                {getFileKindLabel(item)}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Đóng xem trước"
            className="flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-lg text-[#71717A] transition-[background-color,color] duration-150 hover:bg-zinc-100 hover:text-[#18181B]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Preview Body */}
        <div className="flex-1 overflow-y-auto px-5 py-4">
          {/* Visual Preview Surface */}
          <div className="relative overflow-hidden rounded-xl border border-[#E7E6E2] bg-[#FAF9F7]">
            {isPreviewBlocked ? (
              <div className="flex flex-col items-center justify-center px-6 py-10 text-center">
                <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-emerald-50 text-emerald-700 ring-1 ring-inset ring-emerald-200">
                  <ShieldCheck className="h-5 w-5" />
                </div>
                <p className="mt-3 text-[13.5px] font-semibold text-[#18181B]">
                  Safe Mode đang bật
                </p>
                <p className="mt-1 text-[12px] leading-relaxed text-[#71717A]">
                  Bản xem trước hình ảnh, video và nội dung tệp đã được ẩn để bảo vệ quyền riêng tư.
                </p>
                {!item.isFolder && (
                  <button
                    type="button"
                    onClick={() => setRevealedItemId(item.id)}
                    className="mt-3 inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-[#E7E6E2] bg-white px-3 py-1.5 text-[12px] font-medium text-[#18181B] transition-colors hover:bg-zinc-50"
                  >
                    <Eye className="h-3.5 w-3.5" />
                    Hiện tạm tệp này
                  </button>
                )}
              </div>
            ) : gifSrc ? (
              <div className="relative flex max-h-72 min-h-[180px] w-full items-center justify-center bg-[#18181B]/5">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={gifSrc}
                  alt={item.name}
                  className="max-h-72 w-full object-contain"
                />
                <div className="absolute right-2.5 top-2.5 flex items-center gap-1.5">
                  {safeMode && (
                    <button
                      type="button"
                      onClick={() => setRevealedItemId(null)}
                      className="flex cursor-pointer items-center gap-1 rounded-lg bg-[#18181B]/80 px-2.5 py-1 text-[11px] font-medium text-white backdrop-blur-xs hover:bg-[#18181B]"
                    >
                      <EyeOff className="h-3 w-3" />
                      Ẩn lại
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setFullscreenPreview(true)}
                    title="Xem toàn màn hình"
                    className="flex cursor-pointer items-center gap-1 rounded-lg bg-[#18181B]/80 px-2.5 py-1 text-[11px] font-medium text-white backdrop-blur-xs transition-colors hover:bg-[#18181B]"
                  >
                    <Maximize2 className="h-3 w-3" />
                    Phóng to
                  </button>
                </div>
              </div>
            ) : googleEmbedUrl ? (
              <div className="relative h-64 w-full bg-white">
                <iframe
                  src={googleEmbedUrl}
                  title={item.name}
                  className="h-full w-full border-0"
                  allow="autoplay"
                />
                <div className="absolute right-2.5 top-2.5 flex items-center gap-1.5">
                  {safeMode && (
                    <button
                      type="button"
                      onClick={() => setRevealedItemId(null)}
                      className="flex cursor-pointer items-center gap-1 rounded-lg bg-[#18181B]/80 px-2.5 py-1 text-[11px] font-medium text-white backdrop-blur-xs hover:bg-[#18181B]"
                    >
                      <EyeOff className="h-3 w-3" />
                      Ẩn lại
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setFullscreenPreview(true)}
                    title="Xem toàn màn hình"
                    className="flex cursor-pointer items-center gap-1 rounded-lg bg-[#18181B]/80 px-2.5 py-1 text-[11px] font-medium text-white backdrop-blur-xs transition-colors hover:bg-[#18181B]"
                  >
                    <Maximize2 className="h-3 w-3" />
                    Phóng to
                  </button>
                </div>
              </div>
            ) : imageSrc ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={imageSrc}
                alt={item.name}
                referrerPolicy="no-referrer"
                className="max-h-60 w-full object-cover"
              />
            ) : item.previewContent && !item.previewContent.startsWith("data:") ? (
              <div className="max-h-64 overflow-y-auto p-4">
                <pre className="whitespace-pre-wrap break-words font-mono text-[12px] leading-relaxed text-[#27272A]">
                  {item.previewContent}
                </pre>
              </div>
            ) : (
              <div className="flex flex-col items-center justify-center px-6 py-10 text-center">
                <FileIcon item={item} size="lg" />
                <p className="mt-3 text-[13px] font-medium text-[#18181B]">
                  {item.isFolder ? "Thư mục lưu trữ" : getFileKindLabel(item)}
                </p>
                <p className="mt-1 text-[12px] text-[#71717A]">
                  {item.isFolder
                    ? "Nhấn vào thư mục để xem các tệp bên trong."
                    : "Nhấn Tải xuống để mở tệp đầy đủ trên máy của bạn."}
                </p>
              </div>
            )}
          </div>

          {/* Action Buttons */}
          <div className="mt-4 grid grid-cols-2 gap-2">
            {!item.isFolder && !item.trashed && (
              <button
                type="button"
                onClick={() => onDownload(item)}
                className="flex cursor-pointer items-center justify-center gap-1.5 rounded-lg bg-[#18181B] px-3 py-2 text-[12.5px] font-medium text-white transition-[background-color,transform] duration-150 hover:bg-zinc-800 active:scale-[0.97]"
              >
                <Download className="h-3.5 w-3.5" />
                Tải xuống
              </button>
            )}
            {item.webViewLink && !item.trashed && (
              <a
                href={item.webViewLink}
                target="_blank"
                rel="noreferrer"
                className="flex items-center justify-center gap-1.5 rounded-lg border border-[#E7E6E2] bg-white px-3 py-2 text-[12.5px] font-medium text-[#18181B] transition-[background-color] duration-150 hover:bg-zinc-50"
              >
                <ExternalLink className="h-3.5 w-3.5" />
                Mở trên Drive
              </a>
            )}
            {!item.trashed && isAdmin && (
              <>
                <button
                  type="button"
                  onClick={() => onRename(item)}
                  className="flex cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-[#E7E6E2] bg-white px-3 py-2 text-[12.5px] font-medium text-[#18181B] transition-[background-color,transform] duration-150 hover:bg-zinc-50 active:scale-[0.97]"
                >
                  <Pencil className="h-3.5 w-3.5" />
                  Đổi tên
                </button>
                <button
                  type="button"
                  onClick={() => onMove(item)}
                  className="flex cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-[#E7E6E2] bg-white px-3 py-2 text-[12.5px] font-medium text-[#18181B] transition-[background-color,transform] duration-150 hover:bg-zinc-50 active:scale-[0.97]"
                >
                  <FolderInput className="h-3.5 w-3.5" />
                  Di chuyển
                </button>
                <button
                  type="button"
                  onClick={() => onToggleStar(item)}
                  className="flex cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-[#E7E6E2] bg-white px-3 py-2 text-[12.5px] font-medium text-[#18181B] transition-[background-color,transform] duration-150 hover:bg-zinc-50 active:scale-[0.97]"
                >
                  <Star
                    className={`h-3.5 w-3.5 ${
                      item.starred ? "fill-amber-400 text-amber-500" : ""
                    }`}
                  />
                  {item.starred ? "Bỏ sao" : "Gắn sao"}
                </button>
                <button
                  type="button"
                  onClick={() => onTrash(item)}
                  className="flex cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-rose-200 bg-rose-50/70 px-3 py-2 text-[12.5px] font-medium text-rose-700 transition-[background-color,transform] duration-150 hover:bg-rose-100/80 active:scale-[0.97]"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  Bỏ thùng rác
                </button>
              </>
            )}
            {item.trashed && isAdmin && (
              <>
                <button
                  type="button"
                  onClick={() => onRestore(item)}
                  className="flex cursor-pointer items-center justify-center gap-1.5 rounded-lg bg-[#2563EB] px-3 py-2 text-[12.5px] font-medium text-white transition-[background-color,transform] duration-150 hover:bg-[#1D4ED8] active:scale-[0.97]"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  Khôi phục
                </button>
                <button
                  type="button"
                  onClick={() => onDeletePermanent(item)}
                  className="flex cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-[12.5px] font-medium text-rose-700 transition-[background-color,transform] duration-150 hover:bg-rose-100 active:scale-[0.97]"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  Xóa vĩnh viễn
                </button>
              </>
            )}
          </div>

          {/* Metadata */}
          <div className="mt-6 space-y-3 border-t border-[#E7E6E2] pt-4">
            <h3 className="text-[12px] font-semibold text-[#52525B]">
              Thông tin chi tiết
            </h3>
            <dl className="space-y-2.5 text-[13px]">
              <div className="flex items-center justify-between gap-4">
                <dt className="text-[#71717A]">Kích thước</dt>
                <dd className="font-mono text-[12.5px] tabular-nums text-[#18181B]">
                  {item.isFolder ? "—" : formatBytes(item.size)}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-4">
                <dt className="text-[#71717A]">Sửa đổi lần cuối</dt>
                <dd className="text-[#18181B]">
                  {formatRelativeDate(item.modifiedTime)}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-4">
                <dt className="text-[#71717A]">Chủ sở hữu</dt>
                <dd className="truncate text-[#18181B]">
                  {item.owners?.[0]?.displayName || "Tôi"}
                </dd>
              </div>
            </dl>

            {item.description && (
              <div className="pt-2">
                <div className="text-[12px] text-[#71717A]">Mô tả</div>
                <p className="mt-1 text-[13px] leading-relaxed text-[#27272A]">
                  {item.description}
                </p>
              </div>
            )}
          </div>
        </div>
      </aside>

      {/* Fullscreen Preview Lightbox (GIF or Google Drive iframe) */}
      {showFullscreen && (gifSrc || googleEmbedUrl) && (
        <div
          className="fixed inset-0 z-50 flex flex-col bg-black/80 p-4 backdrop-blur-xs sm:p-6"
          onMouseDown={(e) =>
            e.target === e.currentTarget && setFullscreenPreview(false)
          }
        >
          <div className="mb-3 flex items-center justify-between text-white">
            <div className="flex min-w-0 items-center gap-2.5">
              <FileIcon item={item} size="sm" />
              <span className="truncate text-[14px] font-semibold">
                {item.name}
              </span>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => onDownload(item)}
                className="flex cursor-pointer items-center gap-1.5 rounded-lg bg-white/15 px-3 py-1.5 text-[12.5px] font-medium text-white hover:bg-white/25"
              >
                <Download className="h-3.5 w-3.5" />
                Tải xuống
              </button>
              <button
                type="button"
                onClick={() => setFullscreenPreview(false)}
                aria-label="Đóng toàn màn hình"
                className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg bg-white/15 text-white hover:bg-white/25"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>
          {gifSrc ? (
            <div className="flex flex-1 items-center justify-center overflow-hidden rounded-xl border border-white/15 bg-black/40 p-2">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={gifSrc}
                alt={item.name}
                className="max-h-full max-w-full object-contain"
              />
            </div>
          ) : (
            <iframe
              src={googleEmbedUrl!}
              title={item.name}
              className="flex-1 rounded-xl border border-white/15 bg-white"
              allow="autoplay"
            />
          )}
        </div>
      )}
    </>
  );
}
