import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DriveItem } from "@/types/drive";

vi.mock("workflow", () => ({
  sleep: vi.fn().mockResolvedValue(undefined),
}));

const getSearchableFilesMock = vi.fn();
const readFileContentForAiMock = vi.fn().mockResolvedValue(null);
const readMediaForAiMock = vi.fn().mockResolvedValue(null);

vi.mock("@/lib/drive-service", () => ({
  driveService: {
    getSearchableFiles: (...args: unknown[]) => getSearchableFilesMock(...args),
    readFileContentForAi: (...args: unknown[]) => readFileContentForAiMock(...args),
    readMediaForAi: (...args: unknown[]) => readMediaForAiMock(...args),
  },
}));

const getAiSyncJobMock = vi.fn().mockResolvedValue({ status: "running" });
const upsertAiSyncJobMock = vi.fn().mockResolvedValue(undefined);
const pruneOrphanEmbeddingsMock = vi.fn().mockResolvedValue(2);

vi.mock("@/lib/supabase-store", () => ({
  supabaseStore: {
    getAiSyncJob: (...args: unknown[]) => getAiSyncJobMock(...args),
    upsertAiSyncJob: (...args: unknown[]) => upsertAiSyncJobMock(...args),
    pruneOrphanEmbeddings: (...args: unknown[]) =>
      pruneOrphanEmbeddingsMock(...args),
  },
}));

vi.mock("@/lib/ai-config", () => ({
  getResolvedAiConfig: vi.fn().mockResolvedValue({
    provider: "ollama",
    voyageApiKey: "",
    voyageEmbedModel: "",
    ollamaBaseUrl: "http://localhost:11434",
    ollamaModel: "qwen2.5-vl",
  }),
}));

const syncDriveEmbeddingsIndexMock = vi.fn();
const analyzeAndIndexMediaBatchMock = vi.fn();

vi.mock("@/lib/ai-search", () => ({
  syncDriveEmbeddingsIndex: (...args: unknown[]) =>
    syncDriveEmbeddingsIndexMock(...args),
  analyzeAndIndexMediaBatch: (...args: unknown[]) =>
    analyzeAndIndexMediaBatchMock(...args),
}));

import { aiSyncWorkflow } from "@/workflows/ai-sync";

function makeDriveItems(docCount: number, mediaCount: number): DriveItem[] {
  const docs: DriveItem[] = Array.from({ length: docCount }, (_, i) => ({
    id: `doc-${i}`,
    name: `report-${i}.pdf`,
    mimeType: "application/pdf",
    isFolder: false,
    size: 1024,
    modifiedTime: "2026-12-01T00:00:00.000Z",
    createdTime: "2026-12-01T00:00:00.000Z",
    parents: ["root"],
    starred: false,
    trashed: false,
  }));
  const media: DriveItem[] = Array.from({ length: mediaCount }, (_, i) => ({
    id: `img-${i}`,
    name: `photo-${i}.jpg`,
    mimeType: "image/jpeg",
    isFolder: false,
    size: 2048,
    modifiedTime: "2026-12-01T00:00:00.000Z",
    createdTime: "2026-12-01T00:00:00.000Z",
    parents: ["root"],
    starred: false,
    trashed: false,
  }));
  return [...docs, ...media];
}

describe("aiSyncWorkflow Drive API deduplication", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getAiSyncJobMock.mockResolvedValue({ status: "running" });
  });

  it("calls driveService.getSearchableFiles only ONCE across multiple metadata and media batches", async () => {
    const files = makeDriveItems(100, 6);
    getSearchableFilesMock.mockResolvedValue(files);

    // Simulate 3 metadata rounds (remaining: 60 -> 20 -> 0)
    let metaRound = 0;
    syncDriveEmbeddingsIndexMock.mockImplementation(async () => {
      metaRound++;
      const remaining = metaRound === 1 ? 60 : metaRound === 2 ? 20 : 0;
      return {
        totalFiles: files.length,
        remaining,
        rateLimited: false,
      };
    });

    // Simulate 3 media rounds (2 files per batch across 6 media files)
    let mediaRound = 0;
    analyzeAndIndexMediaBatchMock.mockImplementation(
      async (_email: string, batchFiles: DriveItem[]) => {
        mediaRound++;
        // Verify Stage 2 receives only pre-filtered media files (6 items, not all 106)
        expect(batchFiles).toHaveLength(6);
        const start = (mediaRound - 1) * 2;
        const processedIds = batchFiles.slice(start, start + 2).map((f) => f.id);
        return {
          totalMedia: 6,
          alreadyCaptioned: start,
          analyzedNow: processedIds.length,
          remaining: Math.max(0, 6 - (start + processedIds.length)),
          processedIds,
          rateLimited: false,
        };
      }
    );

    const result = await aiSyncWorkflow("owner@example.com");

    expect(result.status).toBe("completed");
    expect(syncDriveEmbeddingsIndexMock).toHaveBeenCalledTimes(3);
    expect(analyzeAndIndexMediaBatchMock).toHaveBeenCalledTimes(3);
    // Previously this would have been 3 + 3 = 6 calls; now it is strictly 1
    expect(getSearchableFilesMock).toHaveBeenCalledTimes(1);
    expect(pruneOrphanEmbeddingsMock).toHaveBeenCalledTimes(1);
    expect(pruneOrphanEmbeddingsMock).toHaveBeenCalledWith(
      "owner@example.com",
      files.map((f) => f.id)
    );
  });
});
