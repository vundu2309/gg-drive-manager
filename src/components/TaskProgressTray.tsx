"use client";

import { AlertCircle, CheckCircle2, Loader2, X } from "lucide-react";

export interface ProgressTask {
  id: string;
  label: string;
  detail?: string;
  progress: number;
  status: "running" | "done" | "error";
}

interface TaskProgressTrayProps {
  tasks: ProgressTask[];
  onDismiss: (id: string) => void;
}

export function TaskProgressTray({ tasks, onDismiss }: TaskProgressTrayProps) {
  if (tasks.length === 0) return null;

  return (
    <div
      aria-live="polite"
      className="pointer-events-none fixed bottom-20 left-3 right-3 z-50 flex flex-col gap-2 sm:bottom-5 sm:left-auto sm:right-5 sm:w-[340px]"
    >
      {tasks.map((task) => {
        const clamped = Math.max(0, Math.min(100, Math.round(task.progress)));
        const barColor =
          task.status === "done"
            ? "bg-emerald-500"
            : task.status === "error"
              ? "bg-rose-500"
              : "bg-[#2563EB]";

        return (
          <div
            key={task.id}
            className="animate-toast-enter pointer-events-auto rounded-xl border border-[#E7E6E2] bg-white p-3 shadow-lg"
          >
            <div className="flex items-start justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2">
                {task.status === "running" ? (
                  <Loader2 className="h-4 w-4 shrink-0 animate-spin text-[#2563EB]" />
                ) : task.status === "done" ? (
                  <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
                ) : (
                  <AlertCircle className="h-4 w-4 shrink-0 text-rose-600" />
                )}
                <span className="truncate text-[12.5px] font-semibold text-[#18181B]">
                  {task.label}
                </span>
              </div>

              <div className="flex shrink-0 items-center gap-1.5">
                <span
                  className={`font-mono text-[11px] font-semibold tabular-nums ${
                    task.status === "done"
                      ? "text-emerald-700"
                      : task.status === "error"
                        ? "text-rose-700"
                        : "text-[#2563EB]"
                  }`}
                >
                  {clamped}%
                </span>
                <button
                  type="button"
                  onClick={() => onDismiss(task.id)}
                  aria-label="Đóng tiến trình"
                  className="flex h-5 w-5 cursor-pointer items-center justify-center rounded text-[#A1A1AA] hover:bg-zinc-100 hover:text-[#18181B]"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            </div>

            {task.detail && (
              <p className="mt-1 truncate text-[11.5px] text-[#71717A]">
                {task.detail}
              </p>
            )}

            <div
              role="progressbar"
              aria-valuenow={clamped}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-label={task.label}
              className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-[#F2F1ED]"
            >
              <div
                className={`h-full rounded-full transition-[width] duration-200 ${barColor}`}
                style={{ width: `${Math.max(task.status === "running" ? 4 : 0, clamped)}%` }}
              />
            </div>
          </div>
        );
      })}
    </div>
  );
}
