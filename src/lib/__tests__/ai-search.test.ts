import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DriveItem } from "@/types/drive";
import {
  AiNotConfiguredError,
  analyzeQuery,
  buildFileChunksForEmbedding,
  buildMediaCaptionPrompt,
  buildRerankDocumentText,
  chunkDocumentText,
  clearQueryAnalysisCache,
  estimateTokenCount,
  extractQueryConstraints,
  loadMediaWithConcurrencyLimit,
  MAX_INLINE_MEDIA_BYTES,
  mergeDetailedExcerpt,
  rrfFuse,
  runRealAiSearch,
  searchDriveForAgent,
} from "@/lib/ai-search";
import * as aiConfig from "@/lib/ai-config";

function makeFiles(count: number): DriveItem[] {
  return Array.from({ length: count }, (_, idx) => ({
    id: `file-${idx}`,
    name: idx === 5 ? "React-Music-Player.zip" : `Document-${idx}.pdf`,
    mimeType: idx === 5 ? "application/zip" : "application/pdf",
    isFolder: false,
    size: 1024 * (idx + 1),
    modifiedTime: "2026-12-01T10:00:00.000Z",
    createdTime: "2026-12-01T10:00:00.000Z",
    parents: ["root"],
    starred: false,
    trashed: false,
  }));
}

describe("runRealAiSearch", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    globalThis.__driveEmbeddingCache = undefined;
  });

  it("throws AiNotConfiguredError when no AI provider is configured", async () => {
    vi.spyOn(aiConfig, "getResolvedAiConfig").mockResolvedValue({
      provider: "none",
      geminiApiKey: "",
      geminiModel: "gemini-3.5-flash-lite",
      openAiApiKey: "",
      openAiBaseUrl: "https://api.openai.com/v1",
      openAiModel: "gpt-4o-mini",
      voyageApiKey: "",
      voyageEmbedModel: "voyage-4-lite",
      voyageRerankModel: "rerank-3",
      useVoyageRerank: true,
      ollamaBaseUrl: "http://localhost:11434",
      ollamaModel: "qwen2.5:7b",
      ollamaEmbedModel: "nomic-embed-text",
    });

    await expect(runRealAiSearch("tìm file", makeFiles(3))).rejects.toBeInstanceOf(
      AiNotConfiguredError
    );
  });

  it("chunks Gemini batchEmbedContents to stay under 100 items and caches embeddings", async () => {
    vi.spyOn(aiConfig, "getResolvedAiConfig").mockResolvedValue({
      provider: "gemini",
      geminiApiKey: "test-key",
      geminiModel: "gemini-3.5-flash-lite",
      openAiApiKey: "",
      openAiBaseUrl: "https://api.openai.com/v1",
      openAiModel: "gpt-4o-mini",
      voyageApiKey: "",
      voyageEmbedModel: "voyage-4-lite",
      voyageRerankModel: "rerank-3",
      useVoyageRerank: true,
      ollamaBaseUrl: "http://localhost:11434",
      ollamaModel: "qwen2.5:7b",
      ollamaEmbedModel: "nomic-embed-text",
    });

    const embedBatchSizes: number[] = [];
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.includes("batchEmbedContents")) {
        const body = JSON.parse(String(init?.body || "{}")) as {
          requests: Array<unknown>;
        };
        embedBatchSizes.push(body.requests.length);
        return new Response(
          JSON.stringify({
            embeddings: body.requests.map((_, i) => ({
              values: [i === 0 ? 1 : 0.5, 0.5],
            })),
          }),
          { status: 200 }
        );
      }

      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      answer: "Tìm thấy file React-Music-Player.zip",
                      interpretedIntent: "Tìm dự án React",
                      explanation: "Có 1 file dự án React khớp.",
                      matches: [
                        {
                          id: "file-5",
                          relevanceScore: 96,
                          matchReason: "Tên file chứa React",
                        },
                      ],
                    }),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200 }
      );
    });

    const files = makeFiles(120);
    const first = await runRealAiSearch("tìm dự án React", files);

    // Query (1) + 120 docs chunked into [80, 40] -> strictly <= 80 per batch
    expect(embedBatchSizes).toEqual([1, 80, 40]);
    expect(first.usedEmbeddings).toBe(true);
    expect(first.totalScanned).toBe(120);
    expect(first.items).toHaveLength(1);
    expect(first.items[0].id).toBe("file-5");

    // Second query should hit cache and only embed the 1 new query string
    embedBatchSizes.length = 0;
    const second = await runRealAiSearch("câu hỏi thứ hai", files);
    expect(embedBatchSizes).toEqual([1]);
    expect(second.usedEmbeddings).toBe(true);
    expect(fetchMock).toHaveBeenCalled();
  });

  it("gracefully falls back to LLM-only if embedding endpoint fails", async () => {
    vi.spyOn(aiConfig, "getResolvedAiConfig").mockResolvedValue({
      provider: "gemini",
      geminiApiKey: "test-key",
      geminiModel: "gemini-3.5-flash-lite",
      openAiApiKey: "",
      openAiBaseUrl: "https://api.openai.com/v1",
      openAiModel: "gpt-4o-mini",
      voyageApiKey: "",
      voyageEmbedModel: "voyage-4-lite",
      voyageRerankModel: "rerank-3",
      useVoyageRerank: true,
      ollamaBaseUrl: "http://localhost:11434",
      ollamaModel: "qwen2.5:7b",
      ollamaEmbedModel: "nomic-embed-text",
    });

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("batchEmbedContents")) {
        return new Response("embed failed", { status: 500 });
      }
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: "```json\n{\"answer\":\"OK\",\"interpretedIntent\":\"Test\",\"explanation\":\"Done\",\"matches\":[{\"id\":\"file-0\",\"relevanceScore\":88,\"matchReason\":\"Matched\"}]}\n```",
                  },
                ],
              },
            },
          ],
        }),
        { status: 200 }
      );
    });

    const result = await runRealAiSearch("test", makeFiles(2));
    expect(result.usedEmbeddings).toBe(false);
    expect(result.items[0].id).toBe("file-0");
    expect(result.answer).toBe("OK");
  });

  it("preserves follow-up contextFileIds, hydrates file text, and sends images to Gemini Vision", async () => {
    vi.spyOn(aiConfig, "getResolvedAiConfig").mockResolvedValue({
      provider: "gemini",
      geminiApiKey: "test-key",
      geminiModel: "gemini-3.5-flash-lite",
      openAiApiKey: "",
      openAiBaseUrl: "https://api.openai.com/v1",
      openAiModel: "gpt-4o-mini",
      voyageApiKey: "",
      voyageEmbedModel: "voyage-4-lite",
      voyageRerankModel: "rerank-3",
      useVoyageRerank: true,
      ollamaBaseUrl: "http://localhost:11434",
      ollamaModel: "qwen2.5:7b",
      ollamaEmbedModel: "nomic-embed-text",
    });

    const files: DriveItem[] = [
      {
        id: "js-1",
        name: "PuzzleSkipHelper.js",
        mimeType: "application/javascript",
        isFolder: false,
        size: 1200,
        modifiedTime: "2026-12-01T10:00:00.000Z",
        createdTime: "2026-12-01T10:00:00.000Z",
        parents: ["root"],
        starred: false,
        trashed: false,
      },
      {
        id: "img-1",
        name: "photo.jpg",
        mimeType: "image/jpeg",
        isFolder: false,
        size: 50000,
        modifiedTime: "2026-12-01T10:00:00.000Z",
        createdTime: "2026-12-01T10:00:00.000Z",
        parents: ["root"],
        starred: false,
        trashed: false,
      },
    ];

    let capturedLlmBody: Record<string, unknown> | null = null;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.includes("batchEmbedContents")) {
        const body = JSON.parse(String(init?.body || "{}")) as {
          requests: Array<unknown>;
        };
        return new Response(
          JSON.stringify({
            embeddings: body.requests.map(() => ({ values: [1, 0] })),
          }),
          { status: 200 }
        );
      }
      capturedLlmBody = JSON.parse(String(init?.body || "{}"));
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      answer: "PuzzleSkipHelper.js chứa hàm bỏ qua câu đố, còn photo.jpg là ảnh phong cảnh.",
                      interpretedIntent: "Giải thích nội dung các tệp ở lượt trước",
                      explanation: "Đã đọc mã nguồn và quan sát ảnh.",
                      matches: [
                        { id: "js-1", relevanceScore: 98, matchReason: "File JS từ lượt trước" },
                        { id: "img-1", relevanceScore: 95, matchReason: "Ảnh từ lượt trước" },
                      ],
                    }),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200 }
      );
    });

    const result = await runRealAiSearch("nội dung của các file đó là gì?", files, {
      history: [
        {
          query: "tìm file js và ảnh",
          answer: "Có 2 file.",
          fileIds: ["js-1", "img-1"],
          fileNames: ["PuzzleSkipHelper.js", "photo.jpg"],
        },
      ],
      contextFileIds: ["js-1", "img-1"],
      contentLoader: async (item) =>
        item.id === "js-1" ? "function skipPuzzle() { return true; }" : null,
      imageLoader: async (item) =>
        item.id === "img-1"
          ? { mimeType: "image/jpeg", base64: "AAAA" }
          : null,
    });

    expect(result.answer).toContain("PuzzleSkipHelper.js");
    const parts = (
      capturedLlmBody as unknown as {
        contents: Array<{ parts: Array<{ text?: string; inlineData?: { data: string } }> }>;
      }
    ).contents[0].parts;
    // Prompt includes hydrated JS source code + conversation history
    expect(parts[0].text).toContain("function skipPuzzle()");
    expect(parts[0].text).toContain("Lịch sử hội thoại gần nhất");
    // Second part is the inline image for Gemini Vision
    expect(parts[1].inlineData?.data).toBe("AAAA");
  });

  it("sends full video/mp4 inlineData for <= 15MB videos and thumbnail for large videos to Gemini", async () => {
    vi.spyOn(aiConfig, "getResolvedAiConfig").mockResolvedValue({
      provider: "gemini",
      geminiApiKey: "test-key",
      geminiModel: "gemini-3.5-flash-lite",
      openAiApiKey: "",
      openAiBaseUrl: "https://api.openai.com/v1",
      openAiModel: "gpt-4o-mini",
      voyageApiKey: "",
      voyageEmbedModel: "voyage-4-lite",
      voyageRerankModel: "rerank-3",
      useVoyageRerank: true,
      ollamaBaseUrl: "http://localhost:11434",
      ollamaModel: "qwen2.5:7b",
      ollamaEmbedModel: "nomic-embed-text",
    });

    const videos: DriveItem[] = [
      {
        id: "vid-small",
        name: "Uo9ALT-l.mp4",
        mimeType: "video/mp4",
        isFolder: false,
        size: 432_000,
        modifiedTime: "2026-12-01T10:00:00.000Z",
        createdTime: "2026-12-01T10:00:00.000Z",
        parents: ["root"],
        starred: false,
        trashed: false,
      },
      {
        id: "vid-large",
        name: "BigMovie.mp4",
        mimeType: "video/mp4",
        isFolder: false,
        size: 50_000_000,
        modifiedTime: "2026-12-01T10:00:00.000Z",
        createdTime: "2026-12-01T10:00:00.000Z",
        parents: ["root"],
        starred: false,
        trashed: false,
      },
    ];

    let capturedParts: Array<{
      text?: string;
      inlineData?: { mimeType: string; data: string };
    }> = [];

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.includes("batchEmbedContents")) {
        const body = JSON.parse(String(init?.body || "{}")) as {
          requests: Array<unknown>;
        };
        return new Response(
          JSON.stringify({
            embeddings: body.requests.map(() => ({ values: [1, 0] })),
          }),
          { status: 200 }
        );
      }
      const parsed = JSON.parse(String(init?.body || "{}")) as {
        contents: Array<{
          parts: Array<{
            text?: string;
            inlineData?: { mimeType: string; data: string };
          }>;
        }>;
      };
      capturedParts = parsed.contents[0].parts;
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      answer: "Video Uo9ALT-l.mp4 là clip demo ngắn, BigMovie.mp4 hiển thị ảnh bìa.",
                      interpretedIntent: "Xem nội dung video",
                      explanation: "Đã phân tích video và thumbnail.",
                      matches: [
                        { id: "vid-small", relevanceScore: 95, matchReason: "Video ngắn" },
                        { id: "vid-large", relevanceScore: 90, matchReason: "Video lớn" },
                      ],
                    }),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200 }
      );
    });

    await runRealAiSearch("nội dung 2 video đó là gì?", videos, {
      contextFileIds: ["vid-small", "vid-large"],
      mediaLoader: async (item) =>
        item.id === "vid-small"
          ? { mimeType: "video/mp4", base64: "VIDEODATA", kind: "video" }
          : {
              mimeType: "image/jpeg",
              base64: "THUMBDATA",
              kind: "video-thumbnail",
            },
    });

    expect(capturedParts[0].text).toContain("Video đầy đủ (xem cả hình & tiếng)");
    expect(capturedParts[0].text).toContain("Ảnh đại diện (thumbnail) của video lớn");
    expect(capturedParts[1].inlineData).toEqual({
      mimeType: "video/mp4",
      data: "VIDEODATA",
    });
    expect(capturedParts[2].inlineData).toEqual({
      mimeType: "image/jpeg",
      data: "THUMBDATA",
    });
  });

  it("extracts exact requested count without confusing sizes, dates, or years", () => {
    expect(extractQueryConstraints("Tìm 20 file ảnh gần nhất").requestedCount).toBe(20);
    expect(extractQueryConstraints("Cho tôi top 15 file nặng nhất")).toMatchObject({
      requestedCount: 15,
      sortPreference: "size_desc",
    });
    expect(
      extractQueryConstraints("Tìm file lớn hơn 5MB trong 7 ngày qua năm 2026")
        .requestedCount
    ).toBeUndefined();
    expect(extractQueryConstraints("Liệt kê tất cả file mp4")).toMatchObject({
      wantsAll: true,
      typeLabel: "video",
    });
  });

  it("enforces exact requestedCount (both top-up when LLM returns too few and trim when too many)", async () => {
    vi.spyOn(aiConfig, "getResolvedAiConfig").mockResolvedValue({
      provider: "gemini",
      geminiApiKey: "test-key",
      geminiModel: "gemini-3.5-flash-lite",
      openAiApiKey: "",
      openAiBaseUrl: "https://api.openai.com/v1",
      openAiModel: "gpt-4o-mini",
      voyageApiKey: "",
      voyageEmbedModel: "voyage-4-lite",
      voyageRerankModel: "rerank-3",
      useVoyageRerank: true,
      ollamaBaseUrl: "http://localhost:11434",
      ollamaModel: "qwen2.5:7b",
      ollamaEmbedModel: "nomic-embed-text",
    });

    const mp4Files: DriveItem[] = Array.from({ length: 25 }, (_, i) => ({
      id: `mp4-${i}`,
      name: `clip-${i}.mp4`,
      mimeType: "video/mp4",
      isFolder: false,
      size: (i + 1) * 100_000,
      modifiedTime: "2026-12-01T10:00:00.000Z",
      createdTime: "2026-12-01T10:00:00.000Z",
      parents: ["root"],
      starred: false,
      trashed: false,
    }));

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.includes("batchEmbedContents")) {
        const body = JSON.parse(String(init?.body || "{}")) as {
          requests: Array<unknown>;
        };
        return new Response(
          JSON.stringify({
            embeddings: body.requests.map(() => ({ values: [1, 0] })),
          }),
          { status: 200 }
        );
      }
      // Simulate LLM lazily returning only 5 matches
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      answer: "Đây là các file video mp4.",
                      interpretedIntent: "Tìm 20 video mp4",
                      explanation: "Đã tìm thấy video.",
                      matches: [0, 1, 2, 3, 4].map((n) => ({
                        id: `mp4-${n}`,
                        relevanceScore: 95,
                        matchReason: "Video MP4",
                      })),
                    }),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200 }
      );
    });

    const res20 = await runRealAiSearch("tìm 20 video mp4", mp4Files);
    expect(res20.items).toHaveLength(20);

    const res3 = await runRealAiSearch("lấy 3 video mp4", mp4Files);
    expect(res3.items).toHaveLength(3);
  });

  it("drops low-similarity unrelated noise in hybrid searchDriveForAgent while keeping exact lexical matches", async () => {
    vi.spyOn(aiConfig, "getResolvedAiConfig").mockResolvedValue({
      provider: "gemini",
      geminiApiKey: "test-key",
      geminiModel: "gemini-3.5-flash-lite",
      openAiApiKey: "",
      openAiBaseUrl: "https://api.openai.com/v1",
      openAiModel: "gpt-4o-mini",
      voyageApiKey: "",
      voyageEmbedModel: "voyage-4-lite",
      voyageRerankModel: "rerank-3",
      useVoyageRerank: true,
      ollamaBaseUrl: "http://localhost:11434",
      ollamaModel: "qwen2.5:7b",
      ollamaEmbedModel: "nomic-embed-text",
    });

    const mixedFiles: DriveItem[] = [
      {
        id: "fish-1",
        name: "video-ho-ca-koi.mp4",
        mimeType: "video/mp4",
        isFolder: false,
        size: 500_000,
        modifiedTime: "2026-12-01T10:00:00.000Z",
        createdTime: "2026-12-01T10:00:00.000Z",
        parents: ["root"],
        starred: false,
        trashed: false,
      },
      {
        id: "noise-1",
        name: "random-clip-xyz.mp4",
        mimeType: "video/mp4",
        isFolder: false,
        size: 500_000,
        modifiedTime: "2026-12-01T10:00:00.000Z",
        createdTime: "2026-12-01T10:00:00.000Z",
        parents: ["root"],
        starred: false,
        trashed: false,
      },
    ];

    vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
      const body = JSON.parse(String(init?.body || "{}")) as {
        requests: Array<{ taskType?: string }>;
      };
      if (body.requests[0]?.taskType === "RETRIEVAL_QUERY") {
        return new Response(
          JSON.stringify({ embeddings: [{ values: [1, 0] }] }),
          { status: 200 }
        );
      }
      // fish-1 has high similarity [0.9, 0.1], noise-1 has low similarity [0.2, 0.98]
      return new Response(
        JSON.stringify({
          embeddings: [
            { values: [0.9, 0.1] },
            { values: [0.2, 0.98] },
          ],
        }),
        { status: 200 }
      );
    });

    const result = await searchDriveForAgent({
      query: "tìm video về cá koi",
      files: mixedFiles,
      fileType: "video",
      sortBy: "relevance",
      limit: 10,
    });

    expect(result.items.length).toBeGreaterThanOrEqual(1);
    expect(result.items[0].id).toBe("fish-1");
    if (result.items.length > 1) {
      expect(result.items[0].similarity!).toBeGreaterThan(
        result.items[1].similarity!
      );
    }
  });

  it("fuses vector and lexical rankings via Reciprocal Rank Fusion (rrfFuse)", () => {
    const fused = rrfFuse(
      [
        ["a", "b", "c"],
        ["c", "a", "d"],
      ],
      60
    );
    expect(fused[0].id).toBe("a");
    expect(fused[1].id).toBe("c");
    expect(fused.map((x) => x.id)).toContain("d");
    expect(fused[0].score).toBeGreaterThan(fused[2].score);
  });

  it("uses Voyage AI 1024-dim embeddings and Voyage Rerank when voyageApiKey is configured", async () => {
    vi.spyOn(aiConfig, "getResolvedAiConfig").mockResolvedValue({
      provider: "gemini",
      geminiApiKey: "test-gemini-key",
      geminiModel: "gemini-3.5-flash-lite",
      openAiApiKey: "",
      openAiBaseUrl: "https://api.openai.com/v1",
      openAiModel: "gpt-4o-mini",
      voyageApiKey: "pa-test-voyage-key",
      voyageEmbedModel: "voyage-4-lite",
      voyageRerankModel: "rerank-3",
      useVoyageRerank: true,
      ollamaBaseUrl: "http://localhost:11434",
      ollamaModel: "qwen2.5:7b",
      ollamaEmbedModel: "nomic-embed-text",
    });

    const files = makeFiles(3);
    files[0].name = "Uo78.mp4";
    files[0].mimeType = "video/mp4";
    files[1].name = "aquarium-fish.mp4";
    files[1].mimeType = "video/mp4";
    files[2].name = "invoice.pdf";
    files[2].mimeType = "application/pdf";

    let calledVoyageEmbed = 0;
    let calledVoyageRerank = 0;

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.includes("api.voyageai.com/v1/embeddings")) {
        calledVoyageEmbed++;
        const parsed = JSON.parse(String(init?.body || "{}")) as {
          input?: string[];
        };
        const count = parsed.input?.length || 1;
        if (count === 1) {
          return new Response(
            JSON.stringify({ data: [{ index: 0, embedding: [0.9, 0.1] }] }),
            { status: 200 }
          );
        }
        return new Response(
          JSON.stringify({
            data: [
              { index: 0, embedding: [0.85, 0.15] },
              { index: 1, embedding: [0.92, 0.08] },
              { index: 2, embedding: [0.1, 0.9] },
            ],
          }),
          { status: 200 }
        );
      }
      if (url.includes("api.voyageai.com/v1/rerank")) {
        calledVoyageRerank++;
        return new Response(
          JSON.stringify({
            data: [
              { index: 0, relevance_score: 0.92 },
              { index: 1, relevance_score: 0.12 },
            ],
          }),
          { status: 200 }
        );
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    });

    const res = await searchDriveForAgent({
      query: "video bể cá",
      files,
      fileType: "video",
      sortBy: "relevance",
      limit: 5,
    });

    expect(calledVoyageEmbed).toBe(2);
    expect(calledVoyageRerank).toBe(1);
    expect(res.items).toHaveLength(1);
    expect(res.items[0].name).toBe("aquarium-fish.mp4");
  });

  it("analyzeQuery uses regex fast-path without calling LLM when intent is explicit", async () => {
    clearQueryAnalysisCache();
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    const res = await analyzeQuery("tìm 5 video mới nhất trong thùng rác", [], {
      cfg: {
        provider: "gemini",
        geminiApiKey: "test-key",
        geminiModel: "gemini-2.0-flash",
        openAiApiKey: "",
        openAiBaseUrl: "https://api.openai.com/v1",
        openAiModel: "gpt-4o-mini",
        voyageApiKey: "",
        voyageEmbedModel: "voyage-4-lite",
        voyageRerankModel: "rerank-3-lite",
        useVoyageRerank: true,
        ollamaBaseUrl: "http://localhost:11434",
        ollamaModel: "qwen2.5:7b",
        ollamaEmbedModel: "nomic-embed-text",
      },
    });

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(res.source).toBe("regex");
    expect(res.file_type).toBe("video");
    expect(res.sort).toBe("newest");
    expect(res.limit).toBe(5);
    expect(res.include_trash).toBe(true);
  });

  it("analyzeQuery calls LLM once for ambiguous queries, caches result, and falls back on invalid JSON", async () => {
    clearQueryAnalysisCache();
    let llmCalls = 0;
    const cfg = {
      provider: "gemini" as const,
      geminiApiKey: "test-key",
      geminiModel: "gemini-2.0-flash",
      openAiApiKey: "",
      openAiBaseUrl: "https://api.openai.com/v1",
      openAiModel: "gpt-4o-mini",
      voyageApiKey: "",
      voyageEmbedModel: "voyage-4-lite",
      voyageRerankModel: "rerank-3-lite",
      useVoyageRerank: true,
      ollamaBaseUrl: "http://localhost:11434",
      ollamaModel: "qwen2.5:7b",
      ollamaEmbedModel: "nomic-embed-text",
    };

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      llmCalls++;
      const url = String(input);
      if (url.includes("generateContent") && llmCalls === 1) {
        return new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [
                    {
                      text: JSON.stringify({
                        semantic_query: "hợp đồng thuê nhà",
                        keywords: ["hop dong", "thue nha"],
                        synonyms: ["lease agreement", "rental contract"],
                        file_type: "pdf",
                        sort: "newest",
                        limit: 3,
                        include_trash: false,
                        date_range: null,
                      }),
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200 }
        );
      }
      // Second distinct query returns invalid JSON -> fallback
      return new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: "not valid json" }] } }],
        }),
        { status: 200 }
      );
    });

    const first = await analyzeQuery("cái giấy tờ thuê nhà hôm trước", [], { cfg });
    const cached = await analyzeQuery("cái giấy tờ thuê nhà hôm trước", [], { cfg });

    expect(llmCalls).toBe(1);
    expect(first.source).toBe("llm");
    expect(first.semantic_query).toBe("hợp đồng thuê nhà");
    expect(first.synonyms).toEqual(["lease agreement", "rental contract"]);
    expect(first.file_type).toBe("pdf");
    expect(first.limit).toBe(3);
    expect(cached).toEqual(first);

    const fallback = await analyzeQuery("tài liệu dự án bí mật", [], { cfg });
    expect(llmCalls).toBe(2);
    expect(fallback.source).toBe("fallback");
    expect(fallback.semantic_query).toBe("tài liệu dự án bí mật");
  });

  it("buildRerankDocumentText includes name, parent path, and caption/excerpt without duplication", () => {
    const item: DriveItem = {
      id: "img-rerank",
      name: "BeCaCanh_2026.jpg",
      mimeType: "image/jpeg",
      isFolder: false,
      size: 2048,
      modifiedTime: "2026-12-01T10:00:00.000Z",
      createdTime: "2026-12-01T10:00:00.000Z",
      parents: ["ThuCung/BeCa"],
      starred: false,
      trashed: false,
    };

    const doc = buildRerankDocumentText(
      item,
      "Bể cá thủy sinh với cá neon màu xanh đỏ và cây rêu xanh."
    );
    expect(doc).toContain("BeCaCanh_2026.jpg");
    expect(doc).toContain("Thu Cung Be Ca");
    expect(doc).toContain("Hình ảnh");
    expect(doc).toContain("Bể cá thủy sinh với cá neon màu xanh đỏ");

    const prompt = buildMediaCaptionPrompt(item, { kind: "image" });
    expect(prompt).toContain("Main subjects/objects");
    expect(prompt).toContain("Dominant colors");
    expect(prompt).toContain("Setting");
    expect(prompt).toContain("visible text");
    expect(prompt).toContain("Keywords (VN/EN)");
    expect(prompt).toContain("Vietnamese and English");
  });

  it("chunkDocumentText splits long documents into 300-500 token chunks and merges back by max similarity", async () => {
    // Build a ~1200-token document where the target keyword appears only near the very end
    const fillerSentence =
      "Báo cáo hoạt động định kỳ của phòng kỹ thuật về hạ tầng máy chủ và kế hoạch bảo trì hệ thống.";
    const longBody = [
      ...Array.from({ length: 42 }, () => fillerSentence),
      "Điều khoản đặc biệt về phạt vi phạm bảo mật dữ liệu khách hàng là 500 triệu đồng.",
      ...Array.from({ length: 8 }, () => fillerSentence),
    ].join(" ");

    const chunks = chunkDocumentText(longBody);
    expect(chunks.length).toBeGreaterThanOrEqual(3);
    for (const chunk of chunks.slice(0, -1)) {
      const tokens = estimateTokenCount(chunk);
      expect(tokens).toBeGreaterThanOrEqual(250);
      expect(tokens).toBeLessThanOrEqual(520);
    }

    const longFile: DriveItem = {
      id: "doc-long",
      name: "HopDongDai.txt",
      mimeType: "text/plain",
      isFolder: false,
      size: 12000,
      modifiedTime: "2026-12-05T10:00:00.000Z",
      createdTime: "2026-12-05T10:00:00.000Z",
      parents: ["PhapLy"],
      starred: false,
      trashed: false,
      previewContent: longBody,
    };

    const distractorFile: DriveItem = {
      id: "doc-short",
      name: "GhiChuNgan.txt",
      mimeType: "text/plain",
      isFolder: false,
      size: 512,
      modifiedTime: "2026-12-05T10:00:00.000Z",
      createdTime: "2026-12-05T10:00:00.000Z",
      parents: ["root"],
      starred: false,
      trashed: false,
      previewContent: "Ghi chú mua sắm văn phòng phẩm hàng tháng.",
    };

    const contextualChunks = buildFileChunksForEmbedding(longFile);
    expect(contextualChunks.length).toBe(chunks.length);
    expect(contextualChunks[0]).toContain("HopDongDai.txt");
    expect(contextualChunks[0]).toContain("[Đoạn 1/");

    vi.spyOn(aiConfig, "getResolvedAiConfig").mockResolvedValue({
      provider: "gemini",
      geminiApiKey: "test-key",
      geminiModel: "gemini-2.0-flash",
      openAiApiKey: "",
      openAiBaseUrl: "https://api.openai.com/v1",
      openAiModel: "gpt-4o-mini",
      voyageApiKey: "",
      voyageEmbedModel: "voyage-4-lite",
      voyageRerankModel: "rerank-3-lite",
      useVoyageRerank: false,
      ollamaBaseUrl: "http://localhost:11434",
      ollamaModel: "qwen2.5:7b",
      ollamaEmbedModel: "nomic-embed-text",
    });

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.includes("batchEmbedContents")) {
        const body = JSON.parse(String(init?.body || "{}")) as {
          requests: Array<{ content: { parts: Array<{ text: string }> } }>;
        };
        return new Response(
          JSON.stringify({
            embeddings: body.requests.map((req) => {
              const t = req.content.parts[0].text.toLowerCase();
              // Only the chunk containing "500 triệu" aligns with the query vector [1, 0]
              if (t.includes("500 triệu") || t.includes("phạt vi phạm")) {
                return { values: [0.98, 0.02] };
              }
              return { values: [0.05, 0.95] };
            }),
          }),
          { status: 200 }
        );
      }
      return new Response("not found", { status: 404 });
    });

    const res = await searchDriveForAgent({
      query: "phạt vi phạm 500 triệu",
      files: [distractorFile, longFile],
      limit: 5,
    });

    expect(res.items[0].id).toBe("doc-long");
  });

  it("mergeDetailedExcerpt appends targeted follow-up details while preserving base description, and overwrites only on explicit rescan", () => {
    const base =
      "A white cat with grey spots sitting on a wooden desk.\nKeywords (VN/EN): mèo trắng, white cat, desk";

    const appended = mergeDetailedExcerpt(
      base,
      "Chú mèo đang đội một chiếc mũ len màu đỏ.",
      { question: "mèo đang đội gì trên đầu?" }
    );
    expect(appended).toContain(base);
    expect(appended).toContain("[Chi tiết bổ sung]: Chú mèo đang đội một chiếc mũ len màu đỏ.");

    const rescanned = mergeDetailedExcerpt(
      base,
      "Fresh full description of the image.",
      { question: "quét lại ảnh này từ đầu" }
    );
    expect(rescanned).toBe("Fresh full description of the image.");
  });

  it("loadMediaWithConcurrencyLimit runs loaders in parallel (max 3), preserves order, and enforces the 18 MB byte cap", async () => {
    const mediaItems: DriveItem[] = Array.from({ length: 6 }, (_, idx) => ({
      id: `img-${idx}`,
      name: `photo-${idx}.jpg`,
      mimeType: "image/jpeg",
      isFolder: false,
      size: 5 * 1024 * 1024,
      modifiedTime: "2026-12-01T10:00:00.000Z",
      createdTime: "2026-12-01T10:00:00.000Z",
      parents: ["root"],
      starred: false,
      trashed: false,
    }));

    // ~5 MB raw payload => ~6.67M base64 chars; 3 files = 15 MB <= 18 MB, 4th file = 20 MB > 18 MB
    const fiveMbBase64 = "A".repeat(Math.ceil((5 * 1024 * 1024 * 4) / 3));
    const twoMbBase64 = "B".repeat(Math.ceil((2 * 1024 * 1024 * 4) / 3));

    let inFlight = 0;
    let maxInFlight = 0;
    // Deliberately make earlier items slower than later items to verify stable output order
    const delaysMs = [60, 50, 40, 30, 20, 10];

    const start = Date.now();
    const parts = await loadMediaWithConcurrencyLimit(
      mediaItems,
      async (item) => {
        const idx = Number(item.id.split("-")[1]);
        inFlight++;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise((r) => setTimeout(r, delaysMs[idx]));
        inFlight--;

        if (idx === 4) {
          throw new Error("Simulated transient Drive download error");
        }
        return {
          mimeType: "image/jpeg",
          // items 0,1,2 = 5MB each (15MB total); item 3 = 5MB (skipped: would be 20MB > 18MB); item 5 = 2MB (fits: 17MB <= 18MB)
          base64: idx === 5 ? twoMbBase64 : fiveMbBase64,
          kind: "image" as const,
        };
      },
      { concurrency: 3, maxTotalBytes: MAX_INLINE_MEDIA_BYTES }
    );
    const elapsedMs = Date.now() - start;

    // Sequential sum of delays is 60+50+40+30+20+10 = 210ms; parallel with concurrency 3 finishes ~70-120ms
    expect(maxInFlight).toBe(3);
    expect(elapsedMs).toBeLessThan(190);

    // Output order must match original candidate order (not completion order)
    // Kept: img-0 (5MB), img-1 (5MB), img-2 (5MB), img-5 (2MB) => total 17MB <= 18MB
    // Skipped: img-3 (5MB would push total to 20MB), img-4 (threw error)
    expect(parts.map((p) => p.fileId)).toEqual(["img-0", "img-1", "img-2", "img-5"]);
    const totalBytes = parts.reduce(
      (sum, p) => sum + Math.floor((p.base64.length * 3) / 4),
      0
    );
    expect(totalBytes).toBeLessThanOrEqual(MAX_INLINE_MEDIA_BYTES);
  });
});
