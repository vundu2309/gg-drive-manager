"use client";

import { RotateCcw } from "lucide-react";

export interface ToastMessage {
  id: number;
  text: string;
  tone?: "default" | "error";
  actionLabel?: string;
  onAction?: () => void;
}

interface ToastStackProps {
  toasts: ToastMessage[];
  onDismiss: (id: number) => void;
}

export function ToastStack({ toasts, onDismiss }: ToastStackProps) {
  if (toasts.length === 0) return null;

  return (
    <div className="pointer-events-none fixed bottom-20 left-3 right-3 z-40 flex flex-col items-end gap-2 sm:bottom-5 sm:left-auto sm:right-5">
      {toasts.map((t) => (
        <div
          key={t.id}
          className={`pointer-events-auto animate-toast-enter flex items-center gap-3 rounded-xl px-4 py-2.5 text-[13px] font-medium shadow-lg ${
            t.tone === "error"
              ? "bg-rose-600 text-white"
              : "bg-[#18181B] text-white"
          }`}
        >
          <span>{t.text}</span>
          {t.actionLabel && t.onAction && (
            <button
              type="button"
              onClick={() => {
                t.onAction?.();
                onDismiss(t.id);
              }}
              className="inline-flex cursor-pointer items-center gap-1 rounded-lg bg-white/15 px-2.5 py-1 text-[12px] font-semibold text-white transition-colors hover:bg-white/25"
            >
              <RotateCcw className="h-3 w-3" />
              <span>{t.actionLabel}</span>
            </button>
          )}
        </div>
      ))}
    </div>
  );
}
