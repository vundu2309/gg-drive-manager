"use client";

import {
  Download,
  FolderInput,
  FolderOpen,
  MoreHorizontal,
  Pencil,
  RotateCcw,
  Star,
  Trash2,
} from "lucide-react";
import type { DriveItem } from "@/types/drive";

export interface ItemActionMenuProps {
  item: DriveItem;
  isAdmin?: boolean;
  isOpen: boolean;
  onToggle: () => void;
  onOpen: () => void;
  onDownload: () => void;
  onRename: () => void;
  onMove: () => void;
  onToggleStar: () => void;
  onTrash: () => void;
  onRestore: () => void;
  onDeletePermanent: () => void;
}

export function ItemActionMenu({
  item,
  isAdmin = true,
  isOpen,
  onToggle,
  onOpen,
  onDownload,
  onRename,
  onMove,
  onToggleStar,
  onTrash,
  onRestore,
  onDeletePermanent,
}: ItemActionMenuProps) {
  return (
    <div
      className="relative"
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      <button
        type="button"
        onClick={onToggle}
        aria-label="Thao tác"
        className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg text-[#71717A] transition-[background-color,color] duration-150 hover:bg-zinc-100 hover:text-[#18181B]"
      >
        <MoreHorizontal className="h-4 w-4" />
      </button>

      {isOpen && (
        <div className="animate-modal-enter absolute right-0 top-8 z-40 w-44 origin-top-right rounded-xl border border-[#E7E6E2] bg-white p-1.5 text-[13px] shadow-xl sm:w-48">
          <button
            type="button"
            onClick={() => {
              onToggle();
              onOpen();
            }}
            className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[#18181B] hover:bg-[#FAF9F7]"
          >
            <FolderOpen className="h-3.5 w-3.5 text-[#71717A]" />
            {item.isFolder ? "Mở thư mục" : "Xem trước"}
          </button>

          {!item.trashed && (
            <>
              {!item.isFolder && (
                <button
                  type="button"
                  onClick={() => {
                    onToggle();
                    onDownload();
                  }}
                  className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[#18181B] hover:bg-[#FAF9F7]"
                >
                  <Download className="h-3.5 w-3.5 text-[#71717A]" />
                  Tải xuống
                </button>
              )}
              {isAdmin && (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      onToggle();
                      onRename();
                    }}
                    className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[#18181B] hover:bg-[#FAF9F7]"
                  >
                    <Pencil className="h-3.5 w-3.5 text-[#71717A]" />
                    Đổi tên
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      onToggle();
                      onMove();
                    }}
                    className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[#18181B] hover:bg-[#FAF9F7]"
                  >
                    <FolderInput className="h-3.5 w-3.5 text-[#71717A]" />
                    Di chuyển
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      onToggle();
                      onToggleStar();
                    }}
                    className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[#18181B] hover:bg-[#FAF9F7]"
                  >
                    <Star
                      className={`h-3.5 w-3.5 ${
                        item.starred
                          ? "fill-amber-400 text-amber-500"
                          : "text-[#71717A]"
                      }`}
                    />
                    {item.starred ? "Bỏ gắn sao" : "Gắn sao"}
                  </button>
                  <div className="my-1 h-px bg-[#F2F1ED]" />
                  <button
                    type="button"
                    onClick={() => {
                      onToggle();
                      onTrash();
                    }}
                    className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-rose-600 hover:bg-rose-50"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    Chuyển vào thùng rác
                  </button>
                </>
              )}
            </>
          )}

          {item.trashed && isAdmin && (
            <>
              <button
                type="button"
                onClick={() => {
                  onToggle();
                  onRestore();
                }}
                className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[#2563EB] hover:bg-blue-50"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Khôi phục
              </button>
              <button
                type="button"
                onClick={() => {
                  onToggle();
                  onDeletePermanent();
                }}
                className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-rose-600 hover:bg-rose-50"
              >
                <Trash2 className="h-3.5 w-3.5" />
                Xóa vĩnh viễn
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}
