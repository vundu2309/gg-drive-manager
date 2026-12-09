// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import evalFixture from "./fixtures/search-eval.json";
import type { DriveItem } from "@/types/drive";

vi.mock("@/lib/ai-config", () => ({
  getResolvedAiConfig: vi.fn().mockResolvedValue({
    provider: "ollama",
    geminiApiKey: "",
    geminiModel: "gemini-2.5-flash",
    openAiApiKey: "",
    openAiBaseUrl: "https://api.openai.com/v1",
    openAiModel: "gpt-4o-mini",
    voyageApiKey: "test-voyage-key",
    voyageEmbedModel: "voyage-multimodal-3.5",
    voyageRerankModel: "rerank-3-lite",
    useVoyageRerank: true,
    ollamaBaseUrl: "http://localhost:11434",
    ollamaModel: "qwen2.5vl:7b",
    ollamaEmbedModel: "nomic-embed-text",
  }),
}));

vi.mock("@/lib/supabase-store", () => ({
  supabaseStore: {
    isConfigured: vi.fn().mockReturnValue(false),
    getIndexedFileTimestamps: vi.fn().mockResolvedValue(new Map()),
    getExistingExcerptsMap: vi.fn().mockResolvedValue(new Map()),
    upsertDriveEmbeddings: vi.fn().mockResolvedValue(0),
    matchDriveFilesByVector: vi.fn().mockResolvedValue([]),
    matchDriveFilesLexical: vi.fn().mockResolvedValue([]),
  },
}));

import { searchDriveForAgent } from "@/lib/ai-search";

const DIMS = 1024;

function normalizeEvalText(input: string): string {
  return input
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function hashString(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/**
 * Deterministic 1024-dim semantic embedding stub using hashed unigrams + character 3-grams.
 * Produces stable cosine similarities without external network calls.
 */
function deterministicEmbed(text: string): number[] {
  const vec = new Float64Array(DIMS);
  const norm = normalizeEvalText(text);
  const tokens = norm.split(" ").filter((t) => t.length >= 2);

  for (const tok of tokens) {
    const idx = hashString(`tok:${tok}`) % DIMS;
    vec[idx] += 2.0;
    // Character trigrams capture partial Vietnamese/English stems
    if (tok.length >= 3) {
      for (let i = 0; i <= tok.length - 3; i++) {
        const tri = tok.slice(i, i + 3);
        vec[hashString(`tri:${tri}`) % DIMS] += 0.45;
      }
    }
  }

  let mag = 0;
  for (let i = 0; i < DIMS; i++) mag += vec[i] * vec[i];
  const denom = Math.sqrt(mag) || 1;
  const out = new Array<number>(DIMS);
  for (let i = 0; i < DIMS; i++) out[i] = vec[i] / denom;
  return out;
}

/**
 * Deterministic Voyage reranker stub: scores query/document token + bigram overlap in [0, 1].
 */
function deterministicRerankScore(query: string, doc: string): number {
  const qTokens = normalizeEvalText(query)
    .split(" ")
    .filter((t) => t.length >= 2);
  if (qTokens.length === 0) return 0;
  const normDoc = normalizeEvalText(doc);
  const docSet = new Set(normDoc.split(" ").filter((t) => t.length >= 2));

  let hits = 0;
  for (const t of qTokens) {
    if (docSet.has(t)) hits += 1;
    else if (normDoc.includes(t)) hits += 0.65;
  }
  const coverage = hits / qTokens.length;
  // Calibrate into realistic Voyage cross-encoder score range [0.05, 0.96]
  return Math.min(0.96, Math.max(0.05, 0.08 + coverage * 0.85));
}

function buildFixtureDriveItems(): DriveItem[] {
  return evalFixture.files.map((f) => ({
    id: f.id,
    name: f.name,
    mimeType: f.mimeType,
    isFolder: f.isFolder,
    size: f.size,
    modifiedTime: f.modifiedTime,
    createdTime: f.modifiedTime,
    parents: [f.path],
    starred: false,
    trashed: false,
    description: f.excerpt || undefined,
    previewContent: f.excerpt || undefined,
  }));
}

describe("Search Evaluation Harness (Recall@10 & MRR)", () => {
  beforeEach(() => {
    globalThis.__driveEmbeddingCache = new Map();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL, init?: RequestInit) => {
        const url = String(input);
        const body = init?.body ? JSON.parse(String(init.body)) : {};

        if (url.includes("/v1/multimodalembeddings")) {
          const inputs = (body.inputs || []) as Array<{
            content?: Array<{ text?: string }>;
          }>;
          const data = inputs.map((entry, index) => {
            const text = (entry.content || [])
              .map((c) => c.text || "")
              .join("\n");
            return { index, embedding: deterministicEmbed(text) };
          });
          return new Response(JSON.stringify({ data }), { status: 200 });
        }

        if (url.includes("/v1/embeddings")) {
          const inputs = (body.input || []) as string[];
          const data = inputs.map((text, index) => ({
            index,
            embedding: deterministicEmbed(text),
          }));
          return new Response(JSON.stringify({ data }), { status: 200 });
        }

        if (url.includes("/v1/rerank")) {
          const query = String(body.query || "");
          const documents = (body.documents || []) as string[];
          const topK =
            typeof body.top_k === "number" ? body.top_k : documents.length;
          const scored = documents
            .map((doc, index) => ({
              index,
              relevance_score: deterministicRerankScore(query, doc),
            }))
            .sort((a, b) => b.relevance_score - a.relevance_score)
            .slice(0, topK);
          return new Response(JSON.stringify({ data: scored }), { status: 200 });
        }

        return new Response(JSON.stringify({ error: "unmocked url" }), {
          status: 404,
        });
      })
    );
  });

  it("computes Recall@10 and MRR across 40 Vietnamese queries", async () => {
    const items = buildFixtureDriveItems();
    const byCategory: Record<
      string,
      { count: number; recallSum: number; mrrSum: number }
    > = {};

    let totalRecall = 0;
    let totalMrr = 0;
    const misses: string[] = [];

    for (const q of evalFixture.queries) {
      const res = await searchDriveForAgent({
        query: q.query,
        files: items,
        fileType: (q.fileType as
          | "all"
          | "image"
          | "video"
          | "pdf"
          | "doc"
          | "spreadsheet"
          | "archive"
          | "folder"
          | undefined) ?? "all",
        sortBy: (q.sortBy as
          | "relevance"
          | "newest"
          | "oldest"
          | "largest"
          | "smallest"
          | undefined) ?? "relevance",
        limit: q.limit ?? 10,
      });

      const returnedIds = res.items.slice(0, 10).map((f) => f.id);
      const relSet = new Set(q.relevantIds);

      const hits = returnedIds.filter((id) => relSet.has(id)).length;
      const recall = hits / q.relevantIds.length;
      const firstRankIdx = returnedIds.findIndex((id) => relSet.has(id));
      const rr = firstRankIdx >= 0 ? 1 / (firstRankIdx + 1) : 0;

      totalRecall += recall;
      totalMrr += rr;

      if (!byCategory[q.category]) {
        byCategory[q.category] = { count: 0, recallSum: 0, mrrSum: 0 };
      }
      byCategory[q.category].count++;
      byCategory[q.category].recallSum += recall;
      byCategory[q.category].mrrSum += rr;

      if (recall < 1 || rr < 1) {
        misses.push(
          `${q.id} (${q.category}) "${q.query}" -> top3=[${returnedIds.slice(0, 3).join(",")}] expected=[${q.relevantIds.join(",")}] rr=${rr.toFixed(2)}`
        );
      }
    }

    const n = evalFixture.queries.length;
    const recallAt10 = totalRecall / n;
    const mrr = totalMrr / n;

    console.log(
      `\n[SEARCH_EVAL] Queries=${n} | Recall@10=${(recallAt10 * 100).toFixed(2)}% | MRR=${mrr.toFixed(4)}`
    );
    for (const [cat, stat] of Object.entries(byCategory)) {
      console.log(
        `  - ${cat.padEnd(11)} (n=${stat.count}): Recall@10=${((stat.recallSum / stat.count) * 100).toFixed(1)}% | MRR=${(stat.mrrSum / stat.count).toFixed(4)}`
      );
    }
    if (misses.length > 0) {
      console.log(`  Non-top1 cases (${misses.length}):\n    ${misses.join("\n    ")}`);
    }

    expect(n).toBeGreaterThanOrEqual(30);
    expect(recallAt10).toBeGreaterThan(0.5);
    expect(mrr).toBeGreaterThan(0.5);
  });
});
