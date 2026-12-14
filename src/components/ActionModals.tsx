"use client";

import { useState } from "react";
import { Check, Copy, Folder, HardDrive, KeyRound, X } from "lucide-react";
import type { DriveItem } from "@/types/drive";

interface NewFolderModalProps {
  open: boolean;
  onClose: () => void;
  onCreate: (name: string) => Promise<void>;
}

export function NewFolderModal({ open, onClose, onCreate }: NewFolderModalProps) {
  if (!open) return null;
  return <NewFolderModalInner onClose={onClose} onCreate={onCreate} />;
}

function NewFolderModalInner({
  onClose,
  onCreate,
}: Omit<NewFolderModalProps, "open">) {
  const [name, setName] = useState("");
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim()) return;
    setSubmitting(true);
    try {
      await onCreate(name.trim());
      onClose();
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 px-4 backdrop-blur-[2px]"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div className="animate-modal-enter w-full max-w-md rounded-2xl border border-[#E7E6E2] bg-white p-5 shadow-xl">
        <div className="flex items-center justify-between">
          <h3 className="text-[15.5px] font-semibold text-[#18181B]">
            Tạo thư mục mới
          </h3>
          <button
            type="button"
            onClick={onClose}
            className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg text-[#71717A] hover:bg-zinc-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <form onSubmit={handleSubmit} className="mt-4">
          <input
            type="text"
            autoFocus
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Nhập tên thư mục..."
            className="w-full rounded-xl border border-[#E7E6E2] bg-[#FAF9F7] px-3.5 py-2.5 text-[14px] text-[#18181B] focus:border-[#2563EB] focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/15"
          />
          <div className="mt-4 flex justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              className="cursor-pointer rounded-lg border border-[#E7E6E2] px-3.5 py-2 text-[13px] font-medium text-[#52525B] hover:bg-zinc-50"
            >
              Hủy
            </button>
            <button
              type="submit"
              disabled={!name.trim() || submitting}
              className="cursor-pointer rounded-lg bg-[#2563EB] px-4 py-2 text-[13px] font-medium text-white transition-[background-color,transform] duration-150 hover:bg-[#1D4ED8] active:scale-[0.97] disabled:opacity-50"
            >
              {submitting ? "Đang tạo..." : "Tạo thư mục"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

interface RenameModalProps {
  item: DriveItem | null;
  onClose: () => void;
  onRename: (id: string, newName: string) => Promise<void>;
}

export function RenameModal({ item, onClose, onRename }: RenameModalProps) {
  if (!item) return null;
  return (
    <RenameModalInner
      key={item.id}
      item={item}
      onClose={onClose}
      onRename={onRename}
    />
  );
}

function RenameModalInner({
  item,
  onClose,
  onRename,
}: {
  item: DriveItem;
  onClose: () => void;
  onRename: (id: string, newName: string) => Promise<void>;
}) {
  const [name, setName] = useState(item.name);
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim()) return;
    setSubmitting(true);
    try {
      await onRename(item.id, name.trim());
      onClose();
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 px-4 backdrop-blur-[2px]"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div className="animate-modal-enter w-full max-w-md rounded-2xl border border-[#E7E6E2] bg-white p-5 shadow-xl">
        <div className="flex items-center justify-between">
          <h3 className="text-[15.5px] font-semibold text-[#18181B]">
            Đổi tên
          </h3>
          <button
            type="button"
            onClick={onClose}
            className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg text-[#71717A] hover:bg-zinc-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <form onSubmit={handleSubmit} className="mt-4">
          <input
            type="text"
            autoFocus
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="w-full rounded-xl border border-[#E7E6E2] bg-[#FAF9F7] px-3.5 py-2.5 text-[14px] text-[#18181B] focus:border-[#2563EB] focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/15"
          />
          <div className="mt-4 flex justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              className="cursor-pointer rounded-lg border border-[#E7E6E2] px-3.5 py-2 text-[13px] font-medium text-[#52525B] hover:bg-zinc-50"
            >
              Hủy
            </button>
            <button
              type="submit"
              disabled={!name.trim() || submitting}
              className="cursor-pointer rounded-lg bg-[#2563EB] px-4 py-2 text-[13px] font-medium text-white transition-[background-color,transform] duration-150 hover:bg-[#1D4ED8] active:scale-[0.97] disabled:opacity-50"
            >
              {submitting ? "Đang lưu..." : "Lưu tên mới"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

interface MoveModalProps {
  item: DriveItem | null;
  bulkIds?: string[];
  folders: DriveItem[];
  onClose: () => void;
  onMove: (id: string, targetFolderId: string) => Promise<void>;
  onBulkMove?: (ids: string[], targetFolderId: string, targetLabel?: string) => Promise<void>;
}

export function MoveModal({
  item,
  bulkIds = [],
  folders,
  onClose,
  onMove,
  onBulkMove,
}: MoveModalProps) {
  const isBulk = bulkIds.length > 0 && !item;
  if (!item && !isBulk) return null;
  return (
    <MoveModalInner
      key={item ? item.id : `bulk-${bulkIds.join(",")}`}
      item={item}
      bulkIds={bulkIds}
      folders={folders}
      onClose={onClose}
      onMove={onMove}
      onBulkMove={onBulkMove}
    />
  );
}

function MoveModalInner({
  item,
  bulkIds,
  folders,
  onClose,
  onMove,
  onBulkMove,
}: {
  item: DriveItem | null;
  bulkIds: string[];
  folders: DriveItem[];
  onClose: () => void;
  onMove: (id: string, targetFolderId: string) => Promise<void>;
  onBulkMove?: (ids: string[], targetFolderId: string, targetLabel?: string) => Promise<void>;
}) {
  const [selectedId, setSelectedId] = useState(item?.parents?.[0] || "root");
  const [submitting, setSubmitting] = useState(false);

  const excludedSet = new Set(item ? [item.id] : bulkIds);
  const availableFolders = folders.filter((f) => !excludedSet.has(f.id));

  async function handleConfirm() {
    setSubmitting(true);
    try {
      if (item) {
        await onMove(item.id, selectedId);
      } else if (bulkIds.length > 0 && onBulkMove) {
        const targetLabel =
          selectedId === "root"
            ? "Drive của tôi"
            : availableFolders.find((f) => f.id === selectedId)?.name;
        await onBulkMove(bulkIds, selectedId, targetLabel);
      }
      onClose();
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 px-4 backdrop-blur-[2px]"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div className="animate-modal-enter w-full max-w-md rounded-2xl border border-[#E7E6E2] bg-white p-5 shadow-xl">
        <div className="flex items-center justify-between">
          <div className="min-w-0">
            <h3 className="text-[15.5px] font-semibold text-[#18181B]">
              {item ? "Di chuyển mục" : `Di chuyển ${bulkIds.length} mục`}
            </h3>
            <p className="mt-0.5 truncate text-[12.5px] text-[#71717A]">
              {item ? item.name : "Chọn thư mục đích cho các mục đã chọn"}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-lg text-[#71717A] hover:bg-zinc-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-4 max-h-64 space-y-1 overflow-y-auto rounded-xl border border-[#E7E6E2] bg-[#FAF9F7] p-2">
          <button
            type="button"
            onClick={() => setSelectedId("root")}
            className={`flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-3 py-2 text-left text-[13.5px] font-medium transition-[background-color,color] duration-150 ${
              selectedId === "root"
                ? "bg-[#2563EB] text-white"
                : "text-[#18181B] hover:bg-white"
            }`}
          >
            <HardDrive className="h-4 w-4 shrink-0" />
            <span>Drive của tôi (Thư mục gốc)</span>
          </button>

          {availableFolders.map((folder) => {
            const active = selectedId === folder.id;
            return (
              <button
                key={folder.id}
                type="button"
                onClick={() => setSelectedId(folder.id)}
                className={`flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-3 py-2 text-left text-[13.5px] font-medium transition-[background-color,color] duration-150 ${
                  active
                    ? "bg-[#2563EB] text-white"
                    : "text-[#18181B] hover:bg-white"
                }`}
              >
                <Folder
                  className={`h-4 w-4 shrink-0 ${
                    active ? "text-white" : "text-amber-500"
                  }`}
                />
                <span className="truncate">{folder.name}</span>
              </button>
            );
          })}
        </div>

        <div className="mt-4 flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="cursor-pointer rounded-lg border border-[#E7E6E2] px-3.5 py-2 text-[13px] font-medium text-[#52525B] hover:bg-zinc-50"
          >
            Hủy
          </button>
          <button
            type="button"
            disabled={submitting}
            onClick={handleConfirm}
            className="cursor-pointer rounded-lg bg-[#2563EB] px-4 py-2 text-[13px] font-medium text-white transition-[background-color,transform] duration-150 hover:bg-[#1D4ED8] active:scale-[0.97] disabled:opacity-50"
          >
            {submitting ? "Đang chuyển..." : "Di chuyển tới đây"}
          </button>
        </div>
      </div>
    </div>
  );
}

interface OAuthSetupModalProps {
  open: boolean;
  onClose: () => void;
}

const ENV_SNIPPET = `GOOGLE_CLIENT_ID=your-client-id.apps.googleusercontent.com
GOOGLE_CLIENT_SECRET=your-client-secret
NEXT_PUBLIC_APP_URL=http://localhost:3005
SESSION_SECRET=replace-with-a-random-32-character-secret`;

export function OAuthSetupModal({ open, onClose }: OAuthSetupModalProps) {
  const [copied, setCopied] = useState(false);

  if (!open) return null;

  function handleCopy() {
    navigator.clipboard.writeText(ENV_SNIPPET);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 px-4 backdrop-blur-[2px]"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div className="animate-modal-enter w-full max-w-lg rounded-2xl border border-[#E7E6E2] bg-white p-6 shadow-xl">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-blue-50 text-[#2563EB]">
              <KeyRound className="h-4 w-4" />
            </div>
            <div>
              <h3 className="text-[15.5px] font-semibold text-[#18181B]">
                Kết nối Google Drive thật (OAuth 2.0)
              </h3>
              <p className="text-[12.5px] text-[#71717A]">
                Thêm credentials vào <code className="font-mono">.env.local</code> rồi khởi động lại server
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg text-[#71717A] hover:bg-zinc-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <ol className="mt-4 space-y-2 text-[13px] leading-relaxed text-[#3F3F46]">
          <li>
            <strong>1.</strong> Mở{" "}
            <a
              href="https://console.cloud.google.com/apis/credentials"
              target="_blank"
              rel="noreferrer"
              className="font-medium text-[#2563EB] underline underline-offset-2"
            >
              Google Cloud Console
            </a>
            , bật <strong>Google Drive API</strong> và tạo{" "}
            <strong>OAuth 2.0 Client ID (Web application)</strong>.
          </li>
          <li>
            <strong>2.</strong> Thêm Authorized redirect URI:{" "}
            <code className="rounded bg-[#F2F1ED] px-1.5 py-0.5 font-mono text-[12px]">
              http://localhost:3005/api/auth/callback
            </code>
          </li>
          <li>
            <strong>3.</strong> Tạo file <code className="font-mono">.env.local</code> ở thư mục gốc với nội dung sau:
          </li>
        </ol>

        <div className="relative mt-3 overflow-hidden rounded-xl border border-[#E7E6E2] bg-[#18181B] p-3.5 text-[#E4E4E7]">
          <button
            type="button"
            onClick={handleCopy}
            className="absolute right-2.5 top-2.5 flex cursor-pointer items-center gap-1 rounded-md bg-white/10 px-2 py-1 text-[11px] font-medium text-white hover:bg-white/20"
          >
            {copied ? (
              <>
                <Check className="h-3 w-3 text-emerald-400" />
                Đã copy
              </>
            ) : (
              <>
                <Copy className="h-3 w-3" />
                Copy
              </>
            )}
          </button>
          <pre className="overflow-x-auto pr-16 font-mono text-[11.5px] leading-relaxed">
            {ENV_SNIPPET}
          </pre>
        </div>

        <div className="mt-5 flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="cursor-pointer rounded-lg bg-[#18181B] px-4 py-2 text-[13px] font-medium text-white hover:bg-zinc-800"
          >
            Đã hiểu, tiếp tục Demo Mode
          </button>
        </div>
      </div>
    </div>
  );
}
