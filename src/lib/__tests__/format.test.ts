import { describe, expect, it } from "vitest";
import { formatBytes, formatRelativeDate, getFileKindLabel } from "@/lib/format";
import type { DriveItem } from "@/types/drive";

function makeItem(overrides: Partial<DriveItem>): DriveItem {
  return {
    id: "id-1",
    name: "sample.txt",
    mimeType: "text/plain",
    isFolder: false,
    size: 1024,
    modifiedTime: new Date().toISOString(),
    createdTime: new Date().toISOString(),
    parents: ["root"],
    starred: false,
    trashed: false,
    ...overrides,
  };
}

describe("formatBytes", () => {
  it("returns em-dash for zero or negative sizes", () => {
    expect(formatBytes(0)).toBe("—");
    expect(formatBytes(-50)).toBe("—");
  });

  it("formats bytes, KB, MB, and GB cleanly", () => {
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(1024)).toBe("1.00 KB");
    expect(formatBytes(5 * 1024 * 1024)).toBe("5.00 MB");
    expect(formatBytes(15 * 1024 * 1024 * 1024)).toBe("15.0 GB");
  });
});

describe("formatRelativeDate", () => {
  it("formats recent timestamps in Vietnamese", () => {
    const now = Date.now();
    expect(formatRelativeDate(new Date(now - 20_000).toISOString())).toBe(
      "Vừa xong"
    );
    expect(formatRelativeDate(new Date(now - 10 * 60_000).toISOString())).toBe(
      "10 phút trước"
    );
    expect(
      formatRelativeDate(new Date(now - 3 * 3_600_000).toISOString())
    ).toBe("3 giờ trước");
    expect(
      formatRelativeDate(new Date(now - 4 * 86_400_000).toISOString())
    ).toBe("4 ngày trước");
  });

  it("formats older timestamps as dd/mm/yyyy", () => {
    const older = new Date("2025-03-15T10:00:00Z").toISOString();
    expect(formatRelativeDate(older)).toMatch(/\d{2}\/\d{2}\/2025/);
  });
});

describe("getFileKindLabel", () => {
  it("detects common file types accurately", () => {
    expect(getFileKindLabel(makeItem({ isFolder: true }))).toBe("Thư mục");
    expect(
      getFileKindLabel(makeItem({ name: "report.pdf", mimeType: "application/pdf" }))
    ).toBe("Tài liệu PDF");
    expect(
      getFileKindLabel(makeItem({ name: "photo.png", mimeType: "image/png" }))
    ).toBe("Hình ảnh");
    expect(
      getFileKindLabel(makeItem({ name: "clip.mp4", mimeType: "video/mp4" }))
    ).toBe("Video");
    expect(
      getFileKindLabel(makeItem({ name: "notes.md", mimeType: "text/markdown" }))
    ).toBe("Ghi chú Markdown");
    expect(
      getFileKindLabel(makeItem({ name: "cfg.json", mimeType: "application/json" }))
    ).toBe("Tệp JSON");
  });
});
