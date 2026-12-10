import { describe, expect, it } from "vitest";
import sharp from "sharp";
import {
  buildGifStoryboardJpeg,
  pickEvenlySpacedFrameIndices,
} from "@/lib/gif-storyboard";

describe("gif-storyboard", () => {
  it("picks 4 evenly spaced frame indices across multi-frame GIFs", () => {
    expect(pickEvenlySpacedFrameIndices(1)).toEqual([0]);
    expect(pickEvenlySpacedFrameIndices(3)).toEqual([0, 1, 2]);
    expect(pickEvenlySpacedFrameIndices(4)).toEqual([0, 1, 2, 3]);
    expect(pickEvenlySpacedFrameIndices(20)).toEqual([0, 6, 13, 19]);
  });

  it("composites a multi-frame animated GIF into a 2x2 JPEG storyboard", async () => {
    // Build a real 6-frame animated GIF in memory using sharp (vertical strip with pageHeight)
    const width = 64;
    const height = 64;
    const frames = 6;
    const raw = Buffer.alloc(width * height * frames * 3);
    for (let f = 0; f < frames; f++) {
      const offset = f * width * height * 3;
      for (let i = 0; i < width * height; i++) {
        raw[offset + i * 3] = (f * 40) % 255;
        raw[offset + i * 3 + 1] = 100;
        raw[offset + i * 3 + 2] = 200;
      }
    }

    const animatedGif = await sharp(raw, {
      raw: { width, height: height * frames, channels: 3, pageHeight: height },
    })
      .gif({ delay: Array(frames).fill(100) })
      .toBuffer();

    const result = await buildGifStoryboardJpeg(animatedGif);
    expect(result).not.toBeNull();
    expect(result!.mimeType).toBe("image/jpeg");
    expect(result!.isStoryboard).toBe(true);
    expect(result!.frameCount).toBe(4);

    const outMeta = await sharp(Buffer.from(result!.base64, "base64")).metadata();
    expect(outMeta.format).toBe("jpeg");
    expect((outMeta.width || 0) > 500).toBe(true);
    expect((outMeta.height || 0) > 400).toBe(true);
  });
});
