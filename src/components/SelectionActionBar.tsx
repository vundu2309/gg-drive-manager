"use client";

import { FolderInput, Sparkles, Star, Trash2, X } from "lucide-react";

interface SelectionActionBarProps {
  selectedCount: number;
  onSelectAll: () => void;
  onAskAi: () => void;
  onBulkMove: () => void;
  onBulkStar: () => void;
  onBulkTrash: () => void;
  onClear: () => void;
}

export function SelectionActionBar({
  selectedCount,
  onSelectAll,
  onAskAi,
  onBulkMove,
  onBulkStar,
  onBulkTrash,
  onClear,
}: SelectionActionBarProps) {
  if (selectedCount <= 0) return null;

  return (
    <div className="sticky top-0 z-20 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-blue-200 bg-blue-50/95 px-3.5 py-2 text-[12.5px] text-blue-950 shadow-sm backdrop-blur-xs">
      <div className="flex items-center gap-2">
        <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-[#2563EB] px-1.5 font-mono text-[11px] font-semibold text-white">
          {selectedCount}
        </span>
        <span className="font-medium">
          Đã chọn {selectedCount} mục · kéo bất kỳ mục nào để di chuyển hàng loạt
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          onClick={onSelectAll}
          className="cursor-pointer rounded-lg border border-blue-200 bg-white px-2.5 py-1 text-[12px] font-medium text-blue-800 hover:bg-blue-100/60"
        >
          Chọn tất cả
        </button>
        <button
          type="button"
          onClick={onAskAi}
          className="inline-flex cursor-pointer items-center gap-1 rounded-lg bg-indigo-600 px-2.5 py-1 text-[12px] font-medium text-white hover:bg-indigo-700"
        >
          <Sparkles className="h-3.5 w-3.5" />
          <span>Hỏi AI</span>
        </button>
        <button
          type="button"
          onClick={onBulkMove}
          className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-blue-200 bg-white px-2.5 py-1 text-[12px] font-medium text-[#18181B] hover:bg-zinc-50"
        >
          <FolderInput className="h-3.5 w-3.5" />
          <span>Di chuyển</span>
        </button>
        <button
          type="button"
          onClick={onBulkStar}
          className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-blue-200 bg-white px-2.5 py-1 text-[12px] font-medium text-amber-700 hover:bg-amber-50"
        >
          <Star className="h-3.5 w-3.5" />
          <span>Gắn sao</span>
        </button>
        <button
          type="button"
          onClick={onBulkTrash}
          className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-rose-200 bg-white px-2.5 py-1 text-[12px] font-medium text-rose-700 hover:bg-rose-50"
        >
          <Trash2 className="h-3.5 w-3.5" />
          <span>Xóa</span>
        </button>
        <button
          type="button"
          onClick={onClear}
          aria-label="Bỏ chọn"
          className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg text-blue-700 hover:bg-blue-100"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  );
}
