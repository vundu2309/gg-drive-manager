function mimeToExtension(mime: string): string {
  const m = mime.toLowerCase().split(";")[0].trim();
  if (m === "image/gif") return "gif";
  if (m === "image/jpeg" || m === "image/jpg") return "jpg";
  if (m === "image/webp") return "webp";
  if (m === "image/svg+xml") return "svg";
  if (m === "image/bmp") return "bmp";
  return "png";
}

function buildPastedFilename(mime: string, index: number): string {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  const suffix = index > 0 ? `-${index + 1}` : "";
  return `pasted-image-${stamp}${suffix}.${mimeToExtension(mime)}`;
}

/**
 * Extracts image files (PNG, JPEG, WebP, GIF, etc.) from a clipboard paste event.
 * Assigns a unique timestamped filename when the clipboard blob has a generic name like "image.png".
 */
export function extractClipboardImageFiles(
  clipboardData: DataTransfer | null | undefined
): File[] {
  if (!clipboardData) return [];

  const rawFiles: File[] = [];
  if (clipboardData.items && clipboardData.items.length > 0) {
    for (let i = 0; i < clipboardData.items.length; i++) {
      const item = clipboardData.items[i];
      if (item.kind === "file" && item.type.startsWith("image/")) {
        const file = item.getAsFile();
        if (file) rawFiles.push(file);
      }
    }
  } else if (clipboardData.files && clipboardData.files.length > 0) {
    for (let i = 0; i < clipboardData.files.length; i++) {
      const file = clipboardData.files[i];
      if (
        file.type.startsWith("image/") ||
        /\.(png|jpe?g|gif|webp|bmp)$/i.test(file.name)
      ) {
        rawFiles.push(file);
      }
    }
  }

  return rawFiles.map((file, idx) => {
    const inferredMime =
      file.type ||
      (file.name.toLowerCase().endsWith(".gif") ? "image/gif" : "image/png");
    const isGenericName =
      !file.name ||
      /^image\.(png|jpe?g|gif|webp)$/i.test(file.name.trim()) ||
      file.name.trim() === "blob";
    const finalName = isGenericName
      ? buildPastedFilename(inferredMime, idx)
      : file.name;
    if (finalName === file.name && file.type === inferredMime) {
      return file;
    }
    return new File([file], finalName, {
      type: inferredMime,
      lastModified: file.lastModified || Date.now(),
    });
  });
}
