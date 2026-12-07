"use client";

import {
  File,
  FileCode2,
  FileImage,
  FileSpreadsheet,
  FileText,
  FileVideo,
  Folder,
  Presentation,
} from "lucide-react";
import type { DriveItem } from "@/types/drive";

interface FileIconProps {
  item: Pick<DriveItem, "name" | "mimeType" | "isFolder">;
  size?: "sm" | "md" | "lg";
}

export function FileIcon({ item, size = "md" }: FileIconProps) {
  const mime = item.mimeType.toLowerCase();
  const name = item.name.toLowerCase();

  const boxClass =
    size === "sm"
      ? "h-8 w-8 rounded-lg"
      : size === "lg"
        ? "h-12 w-12 rounded-xl"
        : "h-9 w-9 rounded-lg";
  const iconClass =
    size === "sm" ? "h-4 w-4" : size === "lg" ? "h-6 w-6" : "h-[18px] w-[18px]";

  if (item.isFolder) {
    return (
      <div
        className={`${boxClass} flex shrink-0 items-center justify-center bg-amber-500/12 text-amber-600 ring-1 ring-inset ring-amber-500/20`}
      >
        <Folder className={`${iconClass} fill-amber-500/25`} />
      </div>
    );
  }

  if (mime === "application/pdf" || name.endsWith(".pdf")) {
    return (
      <div
        className={`${boxClass} flex shrink-0 items-center justify-center bg-rose-500/10 text-rose-600 ring-1 ring-inset ring-rose-500/20`}
      >
        <FileText className={iconClass} />
      </div>
    );
  }

  if (mime.startsWith("image/")) {
    return (
      <div
        className={`${boxClass} flex shrink-0 items-center justify-center bg-sky-500/10 text-sky-600 ring-1 ring-inset ring-sky-500/20`}
      >
        <FileImage className={iconClass} />
      </div>
    );
  }

  if (mime.startsWith("video/")) {
    return (
      <div
        className={`${boxClass} flex shrink-0 items-center justify-center bg-violet-500/10 text-violet-600 ring-1 ring-inset ring-violet-500/20`}
      >
        <FileVideo className={iconClass} />
      </div>
    );
  }

  if (
    mime.includes("spreadsheet") ||
    mime.includes("excel") ||
    name.endsWith(".xlsx") ||
    name.endsWith(".csv")
  ) {
    return (
      <div
        className={`${boxClass} flex shrink-0 items-center justify-center bg-emerald-500/10 text-emerald-600 ring-1 ring-inset ring-emerald-500/20`}
      >
        <FileSpreadsheet className={iconClass} />
      </div>
    );
  }

  if (mime.includes("presentation") || name.endsWith(".pptx")) {
    return (
      <div
        className={`${boxClass} flex shrink-0 items-center justify-center bg-orange-500/10 text-orange-600 ring-1 ring-inset ring-orange-500/20`}
      >
        <Presentation className={iconClass} />
      </div>
    );
  }

  if (
    mime.includes("json") ||
    name.endsWith(".json") ||
    name.endsWith(".ts") ||
    name.endsWith(".js")
  ) {
    return (
      <div
        className={`${boxClass} flex shrink-0 items-center justify-center bg-slate-500/10 text-slate-700 ring-1 ring-inset ring-slate-500/20`}
      >
        <FileCode2 className={iconClass} />
      </div>
    );
  }

  if (
    mime.startsWith("text/") ||
    mime.includes("document") ||
    name.endsWith(".md") ||
    name.endsWith(".docx")
  ) {
    return (
      <div
        className={`${boxClass} flex shrink-0 items-center justify-center bg-blue-500/10 text-blue-600 ring-1 ring-inset ring-blue-500/20`}
      >
        <FileText className={iconClass} />
      </div>
    );
  }

  return (
    <div
      className={`${boxClass} flex shrink-0 items-center justify-center bg-zinc-500/10 text-zinc-600 ring-1 ring-inset ring-zinc-500/20`}
    >
      <File className={iconClass} />
    </div>
  );
}
