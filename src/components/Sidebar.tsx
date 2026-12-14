"use client";

import { useState } from "react";
import {
  Clock,
  Cloud,
  FolderPlus,
  FolderUp,
  HardDrive,
  Image as ImageIcon,
  LogOut,
  Settings2,
  Star,
  Trash2,
  Upload,
  Users,
} from "lucide-react";
import {
  DRIVE_ITEMS_DND_MIME,
  hasInternalDriveDrag,
  parseDraggedIds,
} from "@/lib/drag-drop";
import { formatBytes } from "@/lib/format";
import type { DriveSessionInfo, DriveView, StorageQuota } from "@/types/drive";

type SidebarDropView = "my-drive" | "starred" | "trash";

interface SidebarProps {
  activeView: DriveView;
  onSelectView: (view: DriveView) => void;
  onTriggerUpload: () => void;
  onTriggerFolderUpload?: () => void;
  onOpenNewFolder: () => void;
  onOpenAiSettings: () => void;
  onOpenAdminModal?: () => void;
  onConnectGoogle: () => void;
  onDisconnectGoogle: () => void;
  isDraggingDriveItems?: boolean;
  onDropToSidebarView?: (view: SidebarDropView, itemIds: string[]) => void;
  quota: StorageQuota | null;
  session: DriveSessionInfo | null;
  uploading: boolean;
}

const NAV_ITEMS: Array<{
  id: DriveView;
  label: string;
  icon: typeof HardDrive;
}> = [
  { id: "my-drive", label: "Drive của tôi", icon: HardDrive },
  { id: "recent", label: "Gần đây", icon: Clock },
  { id: "starred", label: "Có gắn sao", icon: Star },
  { id: "photos", label: "Google Photos", icon: ImageIcon },
  { id: "trash", label: "Thùng rác", icon: Trash2 },
];

export function Sidebar({
  activeView,
  onSelectView,
  onTriggerUpload,
  onTriggerFolderUpload,
  onOpenNewFolder,
  onOpenAiSettings,
  onOpenAdminModal,
  onConnectGoogle,
  onDisconnectGoogle,
  isDraggingDriveItems = false,
  onDropToSidebarView,
  quota,
  session,
  uploading,
}: SidebarProps) {
  const [dragOverView, setDragOverView] = useState<SidebarDropView | null>(null);
  const isAdmin = session?.user?.role === "admin";
  const driveConnected = Boolean(session?.driveConnected);
  const usagePct =
    quota && quota.limit > 0
      ? Math.min(100, Math.round((quota.usage / quota.limit) * 100))
      : 0;

  return (
    <aside className="flex h-full w-60 shrink-0 flex-col border-r border-[#E7E6E2] bg-[#F7F7F5] px-3 py-4">
      {/* Brand */}
      <div className="mb-5 flex items-center gap-2.5 px-2">
        <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#18181B] text-white">
          <Cloud className="h-4 w-4" />
        </div>
        <div className="min-w-0">
          <div className="text-[15px] font-semibold tracking-tight text-[#18181B] leading-none">
            DriveFlow
          </div>
          <div className="mt-1 truncate text-[11px] font-medium text-[#71717A] leading-none">
            {session?.mode === "google" ? "Google Drive Live" : "Demo Workspace"}
          </div>
        </div>
      </div>

      {/* Primary Creation Actions (every user owns their personal Drive) */}
      <div className="mb-5 flex gap-2">
        <button
          type="button"
          onClick={onTriggerUpload}
          disabled={uploading}
          className="flex flex-1 cursor-pointer items-center justify-center gap-2 rounded-xl bg-[#2563EB] px-3 py-2.5 text-[13px] font-medium text-white transition-[background-color,transform] duration-150 hover:bg-[#1D4ED8] active:scale-[0.97] disabled:opacity-60"
        >
          <Upload className="h-4 w-4" />
          <span>{uploading ? "Đang tải..." : "Tải lên"}</span>
        </button>
        <button
          type="button"
          onClick={onOpenNewFolder}
          title="Tạo thư mục mới"
          aria-label="Tạo thư mục mới"
          className="flex h-10 w-10 shrink-0 cursor-pointer items-center justify-center rounded-xl border border-[#E7E6E2] bg-white text-[#18181B] transition-[background-color,border-color,transform] duration-150 hover:border-zinc-300 hover:bg-zinc-50 active:scale-[0.97]"
        >
          <FolderPlus className="h-4 w-4" />
        </button>
        {onTriggerFolderUpload && (
          <button
            type="button"
            onClick={onTriggerFolderUpload}
            disabled={uploading}
            title="Tải lên nguyên thư mục"
            aria-label="Tải lên nguyên thư mục"
            className="flex h-10 w-10 shrink-0 cursor-pointer items-center justify-center rounded-xl border border-[#E7E6E2] bg-white text-[#18181B] transition-[background-color,border-color,transform] duration-150 hover:border-zinc-300 hover:bg-zinc-50 active:scale-[0.97] disabled:opacity-60"
          >
            <FolderUp className="h-4 w-4" />
          </button>
        )}
      </div>

      {/* Navigation */}
      <nav className="flex-1 space-y-0.5" aria-label="Điều hướng Drive">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const active = activeView === item.id;
          const isDropTarget =
            item.id === "my-drive" || item.id === "starred" || item.id === "trash";
          const dropView = isDropTarget ? (item.id as SidebarDropView) : null;
          const isHoveredDrop = dropView !== null && dragOverView === dropView;

          const dropHighlightClass = isHoveredDrop
            ? dropView === "trash"
              ? "bg-rose-50 text-rose-700 ring-2 ring-rose-500"
              : dropView === "starred"
                ? "bg-amber-50 text-amber-800 ring-2 ring-amber-400"
                : "bg-blue-50 text-blue-700 ring-2 ring-[#2563EB]"
            : isDraggingDriveItems && dropView
              ? "border border-dashed border-zinc-300/90 text-[#52525B]"
              : active
                ? "bg-white text-[#18181B] ring-1 ring-[#E7E6E2]"
                : "text-[#52525B] hover:bg-black/[0.04] hover:text-[#18181B]";

          const dropHint =
            dropView === "trash"
              ? "Xóa"
              : dropView === "starred"
                ? "Gắn sao"
                : "Thư mục gốc";

          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelectView(item.id)}
              onDragOver={
                dropView
                  ? (e) => {
                      if (!hasInternalDriveDrag(e.dataTransfer)) return;
                      e.preventDefault();
                      e.stopPropagation();
                      e.dataTransfer.dropEffect = "move";
                      if (dragOverView !== dropView) setDragOverView(dropView);
                    }
                  : undefined
              }
              onDragLeave={
                dropView
                  ? () => {
                      if (dragOverView === dropView) setDragOverView(null);
                    }
                  : undefined
              }
              onDrop={
                dropView
                  ? (e) => {
                      if (!hasInternalDriveDrag(e.dataTransfer)) return;
                      e.preventDefault();
                      e.stopPropagation();
                      setDragOverView(null);
                      const ids = parseDraggedIds(
                        e.dataTransfer.getData(DRIVE_ITEMS_DND_MIME)
                      );
                      if (ids.length > 0) {
                        onDropToSidebarView?.(dropView, ids);
                      }
                    }
                  : undefined
              }
              className={`flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-[13.5px] font-medium transition-[background-color,color,box-shadow] duration-150 ${dropHighlightClass}`}
            >
              <span className="flex min-w-0 items-center gap-2.5">
                <Icon
                  className={`h-4 w-4 shrink-0 ${
                    isHoveredDrop
                      ? dropView === "trash"
                        ? "text-rose-600"
                        : dropView === "starred"
                          ? "text-amber-500"
                          : "text-[#2563EB]"
                      : active
                        ? "text-[#2563EB]"
                        : "text-[#71717A]"
                  }`}
                />
                <span className="truncate">{item.label}</span>
              </span>
              {isHoveredDrop && (
                <span className="shrink-0 rounded-md bg-white/80 px-1.5 py-0.5 text-[10px] font-semibold">
                  {dropHint}
                </span>
              )}
            </button>
          );
        })}

        <div className="my-3 h-px bg-[#E7E6E2]" />

        <button
          type="button"
          onClick={onOpenAiSettings}
          className="flex w-full cursor-pointer items-center justify-between rounded-lg px-2.5 py-2 text-[13px] font-medium text-[#52525B] transition-[background-color,color] duration-150 hover:bg-black/[0.04] hover:text-[#18181B]"
        >
          <span className="flex items-center gap-2.5">
            <Settings2 className="h-4 w-4 text-[#71717A]" />
            <span>Cài đặt AI</span>
          </span>
          <span
            className={`h-2 w-2 rounded-full ${
              session?.ai?.configured ? "bg-emerald-500" : "bg-amber-400"
            }`}
            title={
              session?.ai?.configured
                ? `Đang dùng ${session.ai.provider}`
                : "Chưa cấu hình AI"
            }
          />
        </button>

        {session?.authenticated && session.oauthConfigured && (
          <a
            href="/api/auth/google?intent=connect-drive"
            className="flex w-full cursor-pointer items-center justify-between rounded-lg px-2.5 py-2 text-[13px] font-medium text-[#52525B] transition-[background-color,color] duration-150 hover:bg-black/[0.04] hover:text-[#18181B]"
            title={
              driveConnected
                ? `Đang kết nối: ${session.driveEmail || session.user.email}. Bấm để kết nối lại hoặc đổi Google Drive.`
                : "Kết nối Google Drive cá nhân của bạn"
            }
          >
            <span className="flex min-w-0 items-center gap-2.5">
              <HardDrive className="h-4 w-4 shrink-0 text-[#71717A]" />
              <span className="truncate">
                {driveConnected ? "Google Drive cá nhân" : "Kết nối Google Drive"}
              </span>
            </span>
            <span
              className={`h-2 w-2 shrink-0 rounded-full ${
                driveConnected ? "bg-emerald-500" : "bg-amber-400"
              }`}
            />
          </a>
        )}

        {isAdmin && onOpenAdminModal && (
          <button
            type="button"
            onClick={onOpenAdminModal}
            className="flex w-full cursor-pointer items-center justify-between rounded-lg px-2.5 py-2 text-[13px] font-medium text-[#52525B] transition-[background-color,color] duration-150 hover:bg-black/[0.04] hover:text-[#18181B]"
          >
            <span className="flex items-center gap-2.5">
              <Users className="h-4 w-4 text-[#71717A]" />
              <span>Quản trị người dùng</span>
            </span>
          </button>
        )}
      </nav>

      {/* Storage Quota */}
      <div className="mt-4 rounded-xl border border-[#E7E6E2] bg-white p-3.5">
        <div className="mb-2 flex items-center justify-between text-[12px]">
          <span className="font-medium text-[#18181B]">Dung lượng</span>
          <span className="font-mono text-[11px] tabular-nums text-[#71717A]">
            {usagePct}%
          </span>
        </div>
        <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#F2F1ED]">
          <div
            className={`h-full rounded-full transition-[width] duration-300 ${
              usagePct > 85 ? "bg-rose-500" : "bg-[#2563EB]"
            }`}
            style={{ width: `${Math.max(4, usagePct)}%` }}
          />
        </div>
        <div className="mt-2 font-mono text-[11px] tabular-nums text-[#71717A]">
          {quota
            ? `${formatBytes(quota.usage)} / ${formatBytes(quota.limit)}`
            : "Đang tải dung lượng..."}
        </div>
      </div>

      {/* Account / Sign Out */}
      <div className="mt-3 rounded-xl border border-[#E7E6E2] bg-white p-3">
        {session?.authenticated ? (
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <span className="h-2 w-2 shrink-0 rounded-full bg-emerald-500" />
                <span className="truncate text-[12.5px] font-semibold text-[#18181B]">
                  {session.user.name}
                </span>
                <span
                  className={`shrink-0 rounded px-1 py-0.5 text-[9.5px] font-semibold uppercase ${
                    isAdmin
                      ? "bg-indigo-100 text-indigo-700"
                      : "bg-zinc-100 text-zinc-600"
                  }`}
                >
                  {isAdmin ? "Admin" : "Member"}
                </span>
              </div>
              <p className="mt-0.5 truncate text-[11px] text-[#71717A]">
                {session.user.username
                  ? `@${session.user.username}`
                  : session.user.email}
              </p>
            </div>
            <button
              type="button"
              onClick={onDisconnectGoogle}
              title="Đăng xuất"
              aria-label="Đăng xuất"
              className="flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-lg text-[#71717A] transition-[background-color,color] duration-150 hover:bg-rose-50 hover:text-rose-600"
            >
              <LogOut className="h-4 w-4" />
            </button>
          </div>
        ) : (
          <div className="flex items-center justify-between gap-2">
            <span className="text-[12px] text-[#71717A]">
              Đang kiểm tra tài khoản...
            </span>
            <button
              type="button"
              onClick={onConnectGoogle}
              className="cursor-pointer rounded-lg border border-[#E7E6E2] bg-[#FAF9F7] px-2.5 py-1 text-[11.5px] font-medium text-[#18181B] hover:bg-zinc-100"
            >
              Đăng nhập
            </button>
          </div>
        )}
      </div>
    </aside>
  );
}
