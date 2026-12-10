import type { DriveItem } from "@/types/drive";

export function splitIdentifierTokens(input: string): string {
  return input
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .replace(/[-_./\\]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function getVietnameseFileTypeLabel(item: DriveItem): string {
  if (item.isFolder) return "Thư mục";
  const m = item.mimeType.toLowerCase();
  const n = item.name.toLowerCase();
  if (m === "image/gif" || n.endsWith(".gif")) return "Ảnh động GIF";
  if (m.startsWith("image/")) return "Hình ảnh";
  if (m.startsWith("video/")) return "Video";
  if (m === "application/pdf" || n.endsWith(".pdf")) return "Tài liệu PDF";
  if (m.includes("spreadsheet") || m.includes("excel") || /\.(xlsx|xls|csv)$/.test(n)) {
    return "Bảng tính Excel";
  }
  if (m.includes("presentation") || /\.(pptx|ppt)$/.test(n)) {
    return "Bài trình chiếu PowerPoint";
  }
  if (/\.(zip|rar|7z|tar|gz)$/.test(n) || m.includes("zip") || m.includes("rar")) {
    return "Tệp nén lưu trữ";
  }
  if (m.startsWith("text/") || m.includes("document") || /\.(docx?|md|txt|sql|js|ts|json)$/.test(n)) {
    return "Tài liệu văn bản";
  }
  return item.mimeType;
}

export function formatParentPathForSearch(item: DriveItem): string {
  if (!item.parents || item.parents.length === 0) return "";
  const readable = item.parents
    .filter((p) => p && p !== "root" && (p.includes("/") || p.length < 24))
    .map((p) => splitIdentifierTokens(p))
    .filter(Boolean);
  return readable.join(" ");
}

export function buildFileDocumentText(item: DriveItem): string {
  const cleanName = splitIdentifierTokens(item.name);
  const nameLine =
    cleanName && cleanName !== item.name
      ? `${item.name} (${cleanName})`
      : item.name;
  const parentPath = formatParentPathForSearch(item);
  const typeLabel = getVietnameseFileTypeLabel(item);
  const dateLabel = item.modifiedTime
    ? `Ngày sửa: ${item.modifiedTime.slice(0, 10)}`
    : "";
  const parts = [
    nameLine,
    parentPath ? `Thư mục: ${parentPath}` : "",
    `Loại: ${typeLabel}`,
    dateLabel,
    item.description || "",
    item.tags?.length ? item.tags.join(" ") : "",
    item.previewContent && !item.previewContent.startsWith("data:")
      ? item.previewContent.slice(0, 1500)
      : "",
  ];
  return parts.filter(Boolean).join("\n");
}

export const DEFAULT_CHUNK_TARGET_TOKENS = 400;
export const DEFAULT_CHUNK_MIN_TOKENS = 300;
export const DEFAULT_CHUNK_MAX_TOKENS = 500;
export const DEFAULT_CHUNK_OVERLAP_TOKENS = 50;
export const DEFAULT_MAX_CHUNKS_PER_FILE = 20;

/**
 * Estimates token count for Vietnamese + English text (~1.25 tokens per whitespace word).
 */
export function estimateTokenCount(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  const words = trimmed.split(/\s+/).filter(Boolean);
  return Math.ceil(words.length * 1.25);
}

/**
 * Splits long text into overlapping 300–500 token chunks along paragraph/word boundaries.
 * Returns a single-element array when the text already fits within `maxTokens`.
 */
export function chunkDocumentText(
  text: string,
  options: {
    targetTokens?: number;
    minTokens?: number;
    maxTokens?: number;
    overlapTokens?: number;
    maxChunks?: number;
  } = {}
): string[] {
  const cleaned = text.replace(/\r\n/g, "\n").trim();
  if (!cleaned) return [];

  const targetTokens = options.targetTokens ?? DEFAULT_CHUNK_TARGET_TOKENS;
  const minTokens = options.minTokens ?? DEFAULT_CHUNK_MIN_TOKENS;
  const maxTokens = options.maxTokens ?? DEFAULT_CHUNK_MAX_TOKENS;
  const overlapTokens = options.overlapTokens ?? DEFAULT_CHUNK_OVERLAP_TOKENS;
  const maxChunks = options.maxChunks ?? DEFAULT_MAX_CHUNKS_PER_FILE;

  if (estimateTokenCount(cleaned) <= maxTokens) {
    return [cleaned];
  }

  const targetWords = Math.max(120, Math.floor(targetTokens / 1.25));
  const minWords = Math.max(80, Math.floor(minTokens / 1.25));
  const maxWords = Math.max(targetWords, Math.floor(maxTokens / 1.25));
  const overlapWords = Math.max(0, Math.floor(overlapTokens / 1.25));

  const words = cleaned.split(/\s+/).filter(Boolean);
  const chunks: string[] = [];
  let start = 0;

  while (start < words.length && chunks.length < maxChunks) {
    let end = Math.min(words.length, start + targetWords);

    // If remaining tail is small, pull it into this chunk up to maxWords
    if (words.length - end > 0 && words.length - end < Math.floor(minWords * 0.45)) {
      if (words.length - start <= maxWords) {
        end = words.length;
      }
    } else if (end < words.length) {
      // Try to end cleanly at sentence punctuation within [minWords, maxWords]
      const searchUpper = Math.min(words.length, start + maxWords);
      let bestBoundary = -1;
      for (let i = end; i < searchUpper; i++) {
        if (/[.!?。]$/.test(words[i])) {
          bestBoundary = i + 1;
          break;
        }
      }
      if (bestBoundary === -1) {
        const searchLower = Math.max(start + minWords, end - 40);
        for (let i = end - 1; i >= searchLower; i--) {
          if (/[.!?。]$/.test(words[i])) {
            bestBoundary = i + 1;
            break;
          }
        }
      }
      if (bestBoundary !== -1) {
        end = bestBoundary;
      }
    }

    chunks.push(words.slice(start, end).join(" "));
    if (end >= words.length) break;

    const nextStart = Math.max(start + 1, end - overlapWords);
    start = nextStart;
  }

  return chunks;
}

/**
 * Builds contextualized 300–500 token chunks for a Drive file.
 * Short documents return a single metadata+body string; long documents return
 * multiple chunks prefixed with file metadata so every chunk preserves file identity.
 */
export function buildFileChunksForEmbedding(
  item: DriveItem,
  fullText?: string
): string[] {
  const body = (
    fullText ??
    (item.previewContent && !item.previewContent.startsWith("data:")
      ? item.previewContent
      : "")
  ).trim();

  if (!body || estimateTokenCount(body) <= DEFAULT_CHUNK_MAX_TOKENS) {
    const base = buildFileDocumentText(item);
    return fullText && !base.includes(body.slice(0, 80))
      ? [`${base}\n${body}`]
      : [base];
  }

  const cleanName = splitIdentifierTokens(item.name);
  const nameLine =
    cleanName && cleanName !== item.name
      ? `${item.name} (${cleanName})`
      : item.name;
  const parentPath = formatParentPathForSearch(item);
  const typeLabel = getVietnameseFileTypeLabel(item);
  const dateLabel = item.modifiedTime
    ? `Ngày sửa: ${item.modifiedTime.slice(0, 10)}`
    : "";
  const header = [
    nameLine,
    parentPath ? `Thư mục: ${parentPath}` : "",
    `Loại: ${typeLabel}`,
    dateLabel,
  ]
    .filter(Boolean)
    .join(" | ");

  const rawChunks = chunkDocumentText(body);
  return rawChunks.map(
    (chunk, idx) => `${header} [Đoạn ${idx + 1}/${rawChunks.length}]\n${chunk}`
  );
}

export function isChunkableTextFile(item: DriveItem): boolean {
  if (item.isFolder || item.trashed) return false;
  const mime = item.mimeType.toLowerCase();
  return (
    mime === "application/vnd.google-apps.document" ||
    mime === "application/vnd.google-apps.spreadsheet" ||
    mime.startsWith("text/") ||
    mime.includes("json") ||
    mime.includes("javascript") ||
    mime.includes("xml") ||
    /\.(txt|md|js|ts|tsx|jsx|json|css|html|py|java|go|rs|sql|yaml|yml|csv)$/i.test(
      item.name
    )
  );
}
