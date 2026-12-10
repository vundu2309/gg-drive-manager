import { getResolvedAiConfig, type ResolvedAiConfig } from "@/lib/ai-config";
import { supabaseStore } from "@/lib/supabase-store";
import type { DriveItem } from "@/types/drive";
import { EMBED_DIMENSIONS, AiNotConfiguredError } from "./types";
import {
  buildFileChunksForEmbedding,
  buildFileDocumentText,
  DEFAULT_CHUNK_MAX_TOKENS,
  estimateTokenCount,
  isChunkableTextFile,
} from "./chunking";

export function getEmbedModelKey(cfg: ResolvedAiConfig): string {
  if (cfg.voyageApiKey) return `voyage:${cfg.voyageEmbedModel}:${EMBED_DIMENSIONS}:v2`;
  if (cfg.provider === "gemini") return `gemini-embedding-001:${EMBED_DIMENSIONS}:v2`;
  if (cfg.provider === "openai") return `text-embedding-3-small:${EMBED_DIMENSIONS}:v2`;
  return `ollama:${cfg.ollamaEmbedModel}:v2`;
}

declare global {
  var __driveEmbeddingCache: Map<string, number[]> | undefined;
}

function getEmbeddingCache(): Map<string, number[]> {
  if (!globalThis.__driveEmbeddingCache) {
    globalThis.__driveEmbeddingCache = new Map();
  }
  return globalThis.__driveEmbeddingCache;
}

function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

export async function computeEmbeddingsDetailed(
  texts: string[],
  cfg: ResolvedAiConfig,
  taskType: "RETRIEVAL_QUERY" | "RETRIEVAL_DOCUMENT" = "RETRIEVAL_DOCUMENT"
): Promise<{
  vectors: number[][] | null;
  error?: string;
  rateLimited?: boolean;
}> {
  if (texts.length === 0) return { vectors: [] };

  // Chunk into safe batch sizes (Voyage max 128, Gemini batchEmbedContents max 100)
  const CHUNK_SIZE = cfg.voyageApiKey ? 96 : cfg.provider === "gemini" ? 80 : 100;
  const chunks: string[][] = [];
  for (let i = 0; i < texts.length; i += CHUNK_SIZE) {
    chunks.push(texts.slice(i, i + CHUNK_SIZE));
  }

  try {
    // Prefer Voyage AI Embeddings whenever VOYAGE_API_KEY is configured
    if (cfg.voyageApiKey) {
      const model = cfg.voyageEmbedModel || "voyage-multimodal-3.5";
      const isMultimodal = /multimodal/i.test(model);
      const endpoint = isMultimodal
        ? "https://api.voyageai.com/v1/multimodalembeddings"
        : "https://api.voyageai.com/v1/embeddings";
      const allVectors: number[][] = [];
      const inputType = taskType === "RETRIEVAL_QUERY" ? "query" : "document";
      for (const chunk of chunks) {
        const payload = isMultimodal
          ? {
              model,
              input_type: inputType,
              output_dimension: EMBED_DIMENSIONS,
              inputs: chunk.map((text) => ({
                content: [{ type: "text", text }],
              })),
            }
          : {
              model,
              input: chunk,
              input_type: inputType,
              output_dimension: EMBED_DIMENSIONS,
            };

        const res = await fetch(endpoint, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${cfg.voyageApiKey}`,
          },
          body: JSON.stringify(payload),
        });
        if (!res.ok) {
          const errData = (await res.json().catch(() => ({}))) as {
            detail?: string;
            error?: { message?: string };
          };
          return {
            vectors: null,
            rateLimited:
              res.status === 429 ||
              res.status === 502 ||
              res.status === 503 ||
              res.status === 504,
            error:
              errData?.detail ||
              errData?.error?.message ||
              `Voyage AI Embeddings lỗi (${res.status})`,
          };
        }
        const data = (await res.json()) as {
          data?: Array<{ index: number; embedding: number[] }>;
        };
        const sorted = (data.data || []).sort((a, b) => a.index - b.index);
        const vectors = sorted.map((d) => d.embedding);
        if (vectors.length !== chunk.length) {
          return { vectors: null, error: "Voyage AI trả về thiếu vector." };
        }
        allVectors.push(...vectors);
      }
      return { vectors: allVectors };
    }

    if (cfg.provider === "gemini") {
      const model = "gemini-embedding-001";
      const allVectors: number[][] = [];
      // Run chunks sequentially in small batches to avoid hitting Gemini free-tier RPM spikes
      for (const chunk of chunks) {
        const res = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${model}:batchEmbedContents?key=${encodeURIComponent(cfg.geminiApiKey)}`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              requests: chunk.map((text) => ({
                model: `models/${model}`,
                taskType,
                content: { parts: [{ text }] },
                outputDimensionality: EMBED_DIMENSIONS,
              })),
            }),
          }
        );
        if (!res.ok) {
          const errData = (await res.json().catch(() => ({}))) as {
            error?: { message?: string };
          };
          return {
            vectors: null,
            rateLimited: res.status === 429,
            error:
              errData?.error?.message ||
              `Gemini Embeddings lỗi (${res.status})`,
          };
        }
        const data = (await res.json()) as {
          embeddings?: Array<{ values?: number[] }>;
        };
        const vectors = (data.embeddings || []).map((e) => e.values || []);
        if (vectors.length !== chunk.length) {
          return { vectors: null, error: "Gemini trả về thiếu vector." };
        }
        allVectors.push(...vectors);
      }
      return { vectors: allVectors };
    }

    if (cfg.provider === "openai") {
      const openAiBase = (cfg.openAiBaseUrl || "https://api.openai.com/v1").replace(
        /\/$/,
        ""
      );
      const allVectors: number[][] = [];
      for (const chunk of chunks) {
        const res = await fetch(`${openAiBase}/embeddings`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${cfg.openAiApiKey}`,
          },
          body: JSON.stringify({
            model: "text-embedding-3-small",
            dimensions: EMBED_DIMENSIONS,
            input: chunk,
          }),
        });
        if (!res.ok) {
          const errData = (await res.json().catch(() => ({}))) as {
            error?: { message?: string };
          };
          return {
            vectors: null,
            rateLimited: res.status === 429,
            error:
              errData?.error?.message ||
              `OpenAI Embeddings lỗi (${res.status})`,
          };
        }
        const data = (await res.json()) as {
          data?: Array<{ index: number; embedding: number[] }>;
        };
        const sorted = (data.data || []).sort((a, b) => a.index - b.index);
        const vectors = sorted.map((d) => d.embedding);
        if (vectors.length !== chunk.length) {
          return { vectors: null, error: "OpenAI trả về thiếu vector." };
        }
        allVectors.push(...vectors);
      }
      return { vectors: allVectors };
    }

    if (cfg.provider === "ollama" && cfg.ollamaEmbedModel) {
      const allVectors: number[][] = [];
      for (const chunk of chunks) {
        const res = await fetch(`${cfg.ollamaBaseUrl}/api/embed`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            model: cfg.ollamaEmbedModel,
            input: chunk,
          }),
          signal: AbortSignal.timeout(20000),
        });
        if (!res.ok) {
          return { vectors: null, error: `Ollama Embed lỗi (${res.status})` };
        }
        const data = (await res.json()) as { embeddings?: number[][] };
        const vectors = data.embeddings || [];
        if (vectors.length !== chunk.length) {
          return { vectors: null, error: "Ollama trả về thiếu vector." };
        }
        allVectors.push(...vectors);
      }
      return { vectors: allVectors };
    }
  } catch (err) {
    return {
      vectors: null,
      error: err instanceof Error ? err.message : "Lỗi kết nối API Embedding.",
    };
  }

  return { vectors: null, error: "Chưa cấu hình Embedding provider." };
}

export async function computeEmbeddings(
  texts: string[],
  cfg: ResolvedAiConfig,
  taskType: "RETRIEVAL_QUERY" | "RETRIEVAL_DOCUMENT" = "RETRIEVAL_DOCUMENT"
): Promise<number[][] | null> {
  const res = await computeEmbeddingsDetailed(texts, cfg, taskType);
  return res.vectors;
}

export async function rankByVectorSimilarity(
  query: string,
  files: DriveItem[],
  cfg: ResolvedAiConfig,
  options: {
    userEmail?: string;
    includeTrash?: boolean;
    mimePrefix?: string | null;
    modifiedFrom?: string | null;
    modifiedTo?: string | null;
  } = {}
): Promise<{
  ranked: Array<{ file: DriveItem; similarity: number }>;
  usedEmbeddings: boolean;
  usedPgVector: boolean;
  degraded: boolean;
  cachedExcerpts: Map<string, string>;
}> {
  const embedModelKey = getEmbedModelKey(cfg);
  const cachedExcerpts = new Map<string, string>();
  let degraded = false;

  // Fast persistent path: Supabase pgvector (HNSW 1024-dim) + Incremental Sync
  if (options.userEmail && supabaseStore.isConfigured()) {
    const scopedFileIds = files.slice(0, 250).map((f) => f.id);
    const [indexedMap, existingExcerpts] = await Promise.all([
      supabaseStore.getIndexedFileTimestamps(
        options.userEmail,
        embedModelKey,
        scopedFileIds
      ),
      supabaseStore.getExistingExcerptsMap(options.userEmail, scopedFileIds),
    ]);

    // Always pre-populate cachedExcerpts with every known caption/excerpt for this user
    // so lexical matching & Voyage Rerank never miss previously inspected/captioned files
    for (const [fId, excerpt] of existingExcerpts.entries()) {
      cachedExcerpts.set(fId, excerpt);
    }

    const missingFiles: DriveItem[] = [];
    const missingTexts: string[] = [];
    // Keep inline incremental sync small (max 40 files = 1 API call) so it never triggers 429 or blocks search
    for (const file of files) {
      if (missingFiles.length >= 40) break;
      const existingMod = indexedMap.get(file.id);
      const isUpToDate =
        existingMod &&
        Math.abs(
          new Date(existingMod).getTime() - new Date(file.modifiedTime).getTime()
        ) < 2000;
      if (!isUpToDate) {
        missingFiles.push(file);
        const preservedExcerpt = existingExcerpts.get(file.id);
        const baseText = buildFileDocumentText(file);
        missingTexts.push(
          preservedExcerpt ? `${baseText}\n${preservedExcerpt}` : baseText
        );
      }
    }

    // Query embedding is critical; inline doc sync is best-effort and MUST NEVER block pgvector search
    const [queryVecs, docVecs] = await Promise.all([
      computeEmbeddings([query], cfg, "RETRIEVAL_QUERY"),
      missingTexts.length > 0
        ? computeEmbeddings(missingTexts, cfg, "RETRIEVAL_DOCUMENT")
        : Promise.resolve([] as number[][]),
    ]);

    if (
      missingFiles.length > 0 &&
      docVecs &&
      docVecs.length === missingFiles.length
    ) {
      await supabaseStore.upsertDriveEmbeddings(
        options.userEmail,
        embedModelKey,
        missingFiles.map((file, i) => ({
          fileId: file.id,
          modifiedTime: file.modifiedTime,
          name: file.name,
          mimeType: file.mimeType,
          size: file.size,
          starred: file.starred,
          trashed: file.trashed,
          contentExcerpt: existingExcerpts.get(file.id) ?? undefined,
          embedding: docVecs[i],
        }))
      );
    }

    if (
      queryVecs &&
      queryVecs.length === 1 &&
      queryVecs[0].length === EMBED_DIMENSIONS
    ) {
      const queryVector = queryVecs[0];
      const pgVectorRes = await supabaseStore.matchDriveFilesByVectorWithStatus(
        options.userEmail,
        embedModelKey,
        queryVector,
        Boolean(options.includeTrash),
        120,
        {
          mimePrefix: options.mimePrefix ?? null,
          modifiedFrom: options.modifiedFrom ?? null,
          modifiedTo: options.modifiedTo ?? null,
        }
      );
      if (pgVectorRes.degraded) {
        degraded = true;
        console.warn(
          JSON.stringify({
            event: "ai_search_degraded",
            stage: "match_drive_files",
            embedModel: embedModelKey,
            error: pgVectorRes.error || "pgvector RPC failed",
          })
        );
      }
      const pgMatches = pgVectorRes.results;

      if (pgMatches.length > 0) {
        const simMap = new Map<string, number>();
        for (const m of pgMatches) {
          simMap.set(m.fileId, m.similarity);
          if (
            m.contentExcerpt &&
            !m.contentExcerpt.startsWith("[Voyage Multimodal")
          ) {
            cachedExcerpts.set(m.fileId, m.contentExcerpt);
          }
        }

        const scored = files.map((file) => ({
          file,
          similarity: simMap.get(file.id) ?? 0,
        }));
        scored.sort((a, b) => b.similarity - a.similarity);

        return {
          ranked: scored,
          usedEmbeddings: true,
          usedPgVector: true,
          degraded,
          cachedExcerpts,
        };
      }
    }
  }

  // Fallback path: in-memory cosine cache (Demo Mode or non-1024 Ollama model)
  // Supports multi-chunk scoring for long documents (merged back to file by max similarity)
  const cache = getEmbeddingCache();
  const embedPool = files.slice(0, 240);
  const fileChunkKeys = new Map<string, string[]>();
  const missingKeys: string[] = [];
  const missingTexts: string[] = [];

  for (const file of embedPool) {
    const excerpt = cachedExcerpts.get(file.id);
    const chunks = buildFileChunksForEmbedding(file, excerpt);
    const keys: string[] = [];
    for (let idx = 0; idx < chunks.length; idx++) {
      const key =
        chunks.length === 1
          ? `${embedModelKey}:${file.id}:${file.modifiedTime}`
          : `${embedModelKey}:${file.id}:${file.modifiedTime}:c${idx}`;
      keys.push(key);
      if (!cache.has(key)) {
        missingKeys.push(key);
        missingTexts.push(chunks[idx]);
      }
    }
    fileChunkKeys.set(file.id, keys);
  }

  const [queryVecs, docVecs] = await Promise.all([
    computeEmbeddings([query], cfg, "RETRIEVAL_QUERY"),
    missingTexts.length > 0
      ? computeEmbeddings(missingTexts, cfg, "RETRIEVAL_DOCUMENT")
      : Promise.resolve([] as number[][]),
  ]);

  if (
    !queryVecs ||
    queryVecs.length !== 1 ||
    !docVecs ||
    docVecs.length !== missingTexts.length
  ) {
    return {
      ranked: files.map((file) => ({ file, similarity: 0 })),
      usedEmbeddings: false,
      usedPgVector: false,
      degraded,
      cachedExcerpts,
    };
  }

  const queryVector = queryVecs[0];
  for (let i = 0; i < missingKeys.length; i++) {
    cache.set(missingKeys[i], docVecs[i]);
  }

  const scored = files.map((file) => {
    const keys = fileChunkKeys.get(file.id) || [
      `${embedModelKey}:${file.id}:${file.modifiedTime}`,
    ];
    let bestSim = 0;
    for (const key of keys) {
      const docVec = cache.get(key);
      if (!docVec) continue;
      const sim = Math.max(0, cosineSimilarity(queryVector, docVec));
      if (sim > bestSim) bestSim = sim;
    }
    return { file, similarity: bestSim };
  });

  scored.sort((a, b) => b.similarity - a.similarity);
  return {
    ranked: scored,
    usedEmbeddings: true,
    usedPgVector: false,
    degraded,
    cachedExcerpts,
  };
}

export async function syncDriveEmbeddingsIndex(
  userEmail: string,
  files: DriveItem[],
  batchSize = 80,
  options?: {
    contentLoader?: (item: DriveItem) => Promise<string | null>;
  }
): Promise<{
  totalFiles: number;
  alreadyIndexed: number;
  newlyIndexed: number;
  chunksIndexed?: number;
  remaining: number;
  embedModel: string;
  rateLimited?: boolean;
  error?: string;
}> {
  const cfg = await getResolvedAiConfig(userEmail);
  const isConfigured =
    Boolean(cfg.voyageApiKey) ||
    (cfg.provider === "gemini" && Boolean(cfg.geminiApiKey)) ||
    (cfg.provider === "openai" && Boolean(cfg.openAiApiKey)) ||
    (cfg.provider === "ollama" &&
      Boolean(cfg.ollamaBaseUrl && cfg.ollamaEmbedModel));

  if (!isConfigured) {
    throw new AiNotConfiguredError(
      "Chưa cấu hình Voyage AI hoặc AI Provider để đồng bộ Vector Index."
    );
  }

  const embedModelKey = getEmbedModelKey(cfg);
  const [indexedMap, existingExcerpts] = await Promise.all([
    supabaseStore.getIndexedFileTimestamps(userEmail, embedModelKey),
    supabaseStore.getExistingExcerptsMap(userEmail),
  ]);

  const missingFiles: DriveItem[] = [];
  const missingTexts: string[] = [];

  for (const file of files) {
    const existingMod = indexedMap.get(file.id);
    const isUpToDate =
      existingMod &&
      Math.abs(
        new Date(existingMod).getTime() - new Date(file.modifiedTime).getTime()
      ) < 2000;
    if (!isUpToDate) {
      missingFiles.push(file);
      const preservedExcerpt = existingExcerpts.get(file.id);
      const baseText = buildFileDocumentText(file);
      missingTexts.push(
        preservedExcerpt ? `${baseText}\n${preservedExcerpt}` : baseText
      );
    }
  }

  const alreadyIndexed = files.length - missingFiles.length;
  const safeBatchSize = Math.max(10, Math.min(120, Math.round(batchSize)));
  const batchFiles = missingFiles.slice(0, safeBatchSize);
  const batchTexts = missingTexts.slice(0, safeBatchSize);

  // Optionally load full text for chunkable text/Docs files in this batch (capped at 6/batch for speed)
  const loadedFullTextMap = new Map<string, string>();
  if (options?.contentLoader && batchFiles.length > 0) {
    const textCandidates = batchFiles
      .filter((f) => isChunkableTextFile(f))
      .slice(0, 6);
    if (textCandidates.length > 0) {
      const loaded = await Promise.all(
        textCandidates.map(async (f) => ({
          id: f.id,
          text: await options.contentLoader!(f).catch(() => null),
        }))
      );
      for (const item of loaded) {
        if (item.text && item.text.trim()) {
          loadedFullTextMap.set(item.id, item.text.trim());
        }
      }
      for (let i = 0; i < batchFiles.length; i++) {
        const fullText = loadedFullTextMap.get(batchFiles[i].id);
        if (fullText && !existingExcerpts.has(batchFiles[i].id)) {
          const baseText = buildFileDocumentText({
            ...batchFiles[i],
            previewContent: fullText.slice(0, 1500),
          });
          batchTexts[i] = baseText;
        }
      }
    }
  }

  let newlyIndexed = 0;
  let chunksIndexed = 0;
  let embedError: string | undefined;
  let rateLimited = false;

  if (batchFiles.length > 0) {
    const embRes = await computeEmbeddingsDetailed(
      batchTexts,
      cfg,
      "RETRIEVAL_DOCUMENT"
    );
    if (embRes.vectors && embRes.vectors.length === batchFiles.length) {
      newlyIndexed = await supabaseStore.upsertDriveEmbeddings(
        userEmail,
        embedModelKey,
        batchFiles.map((file, i) => ({
          fileId: file.id,
          modifiedTime: file.modifiedTime,
          name: file.name,
          mimeType: file.mimeType,
          size: file.size,
          starred: file.starred,
          trashed: file.trashed,
          contentExcerpt:
            existingExcerpts.get(file.id) ??
            loadedFullTextMap.get(file.id)?.slice(0, 2000) ??
            undefined,
          embedding: embRes.vectors![i],
        }))
      );

      // Build and index 300-500 token chunks for any long documents in this batch
      const chunkEntries: Array<{
        file: DriveItem;
        chunkIndex: number;
        chunkText: string;
      }> = [];
      for (const file of batchFiles) {
        const fullText =
          loadedFullTextMap.get(file.id) ||
          existingExcerpts.get(file.id) ||
          (file.previewContent && !file.previewContent.startsWith("data:")
            ? file.previewContent
            : "");
        if (!fullText || estimateTokenCount(fullText) <= DEFAULT_CHUNK_MAX_TOKENS) {
          continue;
        }
        const chunks = buildFileChunksForEmbedding(file, fullText);
        if (chunks.length > 1) {
          chunks.forEach((chunkText, chunkIndex) => {
            chunkEntries.push({ file, chunkIndex, chunkText });
          });
        }
      }

      if (chunkEntries.length > 0) {
        const chunkEmb = await computeEmbeddingsDetailed(
          chunkEntries.map((c) => c.chunkText),
          cfg,
          "RETRIEVAL_DOCUMENT"
        );
        if (chunkEmb.vectors && chunkEmb.vectors.length === chunkEntries.length) {
          chunksIndexed = await supabaseStore.upsertDriveChunks(
            userEmail,
            embedModelKey,
            chunkEntries.map((entry, idx) => ({
              fileId: entry.file.id,
              chunkIndex: entry.chunkIndex,
              modifiedTime: entry.file.modifiedTime,
              mimeType: entry.file.mimeType,
              trashed: entry.file.trashed,
              chunkText: entry.chunkText,
              embedding: chunkEmb.vectors![idx],
            }))
          );
        }
      }
    } else {
      embedError = embRes.error || "Không thể tạo vector embedding.";
      rateLimited = Boolean(embRes.rateLimited);
    }
  }

  return {
    totalFiles: files.length,
    alreadyIndexed,
    newlyIndexed,
    chunksIndexed,
    remaining: Math.max(0, missingFiles.length - newlyIndexed),
    embedModel: embedModelKey,
    ...(rateLimited ? { rateLimited: true } : {}),
    ...(embedError ? { error: embedError } : {}),
  };
}
