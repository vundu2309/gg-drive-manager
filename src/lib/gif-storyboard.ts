import sharp from "sharp";

/**
 * Picks up to `count` evenly spaced frame indices from [0, totalPages - 1]
 * (e.g. start, 1/3, 2/3, end) so Vision models see the full progression of an animated GIF.
 */
export function pickEvenlySpacedFrameIndices(
  totalPages: number,
  count = 4
): number[] {
  if (totalPages <= 1) return [0];
  if (totalPages <= count) {
    return Array.from({ length: totalPages }, (_, i) => i);
  }
  const indices: number[] = [];
  for (let i = 0; i < count; i++) {
    const idx = Math.round((i * (totalPages - 1)) / (count - 1));
    if (!indices.includes(idx)) {
      indices.push(idx);
    }
  }
  return indices;
}

/**
 * Extracts 4 evenly spaced frames from an animated GIF and composites them into a crisp
 * 2x2 JPEG storyboard (top-left -> top-right -> bottom-left -> bottom-right).
 * Single-frame GIFs are converted to a single clean JPEG.
 */
export async function buildGifStoryboardJpeg(gifBuffer: Buffer): Promise<{
  base64: string;
  mimeType: "image/jpeg";
  frameCount: number;
  isStoryboard: boolean;
} | null> {
  try {
    const meta = await sharp(gifBuffer, { animated: true }).metadata();
    const totalPages = Math.max(1, meta.pages ?? 1);
    const frameW = meta.width || 480;
    const frameH = meta.pageHeight || Math.round((meta.height || 480) / totalPages) || 480;

    if (totalPages <= 1) {
      const jpeg = await sharp(gifBuffer, { page: 0 })
        .resize({
          width: 1024,
          height: 1024,
          fit: "inside",
          withoutEnlargement: true,
        })
        .jpeg({ quality: 86 })
        .toBuffer();
      return {
        base64: jpeg.toString("base64"),
        mimeType: "image/jpeg",
        frameCount: 1,
        isStoryboard: false,
      };
    }

    const indices = pickEvenlySpacedFrameIndices(totalPages, 4);
    const cols = 2;
    const rows = Math.ceil(indices.length / cols);
    const aspect = frameH / Math.max(1, frameW);
    const cellW = Math.min(480, Math.max(280, frameW));
    const cellH = Math.min(480, Math.max(200, Math.round(cellW * aspect)));
    const gap = 4;

    const canvasW = cols * cellW + (cols - 1) * gap;
    const canvasH = rows * cellH + (rows - 1) * gap;

    const frameBuffers = await Promise.all(
      indices.map((pageIdx) =>
        sharp(gifBuffer, { page: pageIdx })
          .resize(cellW, cellH, {
            fit: "contain",
            background: { r: 17, g: 17, b: 17, alpha: 1 },
          })
          .png()
          .toBuffer()
      )
    );

    const composites = frameBuffers.map((input, idx) => ({
      input,
      left: (idx % cols) * (cellW + gap),
      top: Math.floor(idx / cols) * (cellH + gap),
    }));

    const storyboard = await sharp({
      create: {
        width: canvasW,
        height: canvasH,
        channels: 3,
        background: { r: 24, g: 24, b: 27 },
      },
    })
      .composite(composites)
      .jpeg({ quality: 86 })
      .toBuffer();

    return {
      base64: storyboard.toString("base64"),
      mimeType: "image/jpeg",
      frameCount: indices.length,
      isStoryboard: true,
    };
  } catch {
    return null;
  }
}
