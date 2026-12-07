import type { DriveItem } from "@/types/drive";

export function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return "—";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex++;
  }
  const decimals = unitIndex === 0 ? 0 : value >= 100 ? 0 : value >= 10 ? 1 : 2;
  return `${value.toFixed(decimals)} ${units[unitIndex]}`;
}

export function formatRelativeDate(isoString: string): string {
  const date = new Date(isoString);
  const diffMs = Date.now() - date.getTime();
  const diffMin = Math.floor(diffMs / 60_000);
  const diffHr = Math.floor(diffMs / 3_600_000);
  const diffDay = Math.floor(diffMs / 86_400_000);

  if (diffMin < 1) return "Vừa xong";
  if (diffMin < 60) return `${diffMin} phút trước`;
  if (diffHr < 24) return `${diffHr} giờ trước`;
  if (diffDay < 7) return `${diffDay} ngày trước`;

  return date.toLocaleDateString("vi-VN", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  });
}

export function getFileKindLabel(item: DriveItem): string {
  if (item.isFolder) return "Thư mục";
  const mime = item.mimeType.toLowerCase();
  const name = item.name.toLowerCase();

  if (mime === "application/pdf" || name.endsWith(".pdf")) return "Tài liệu PDF";
  if (mime.startsWith("image/")) return "Hình ảnh";
  if (mime.startsWith("video/")) return "Video";
  if (mime.startsWith("audio/")) return "Âm thanh";
  if (mime.includes("spreadsheet") || mime.includes("excel") || name.endsWith(".xlsx"))
    return "Bảng tính";
  if (mime.includes("presentation") || name.endsWith(".pptx"))
    return "Trang trình bày";
  if (mime.includes("json") || name.endsWith(".json")) return "Tệp JSON";
  if (name.endsWith(".md") || mime === "text/markdown") return "Ghi chú Markdown";
  if (mime.includes("word") || mime.includes("document") || name.endsWith(".docx"))
    return "Tài liệu văn bản";
  if (mime.startsWith("text/")) return "Văn bản thuần";
  return "Tệp dữ liệu";
}
