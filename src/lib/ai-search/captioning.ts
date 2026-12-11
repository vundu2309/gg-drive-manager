import { getResolvedAiConfig, type ResolvedAiConfig } from "@/lib/ai-config";
import { supabaseStore } from "@/lib/supabase-store";
import type { DriveItem } from "@/types/drive";
import {
  AiNotConfiguredError,
  EMBED_DIMENSIONS,
  type LoadedMediaForAi,
} from "./types";
import {
  buildFileChunksForEmbedding,
  buildFileDocumentText,
  DEFAULT_CHUNK_MAX_TOKENS,
  estimateTokenCount,
} from "./chunking";
import {
  computeEmbeddings,
  getEmbedModelKey,
  syncDriveEmbeddingsIndex,
} from "./embeddings";

export function buildMediaCaptionPrompt(
  item: DriveItem,
  media: Pick<LoadedMediaForAi, "kind">,
  options?: { detailed?: boolean; question?: string }
): string {
  const isDetailed = Boolean(options?.detailed);
  const lengthRule = isDetailed
    ? "Write a thorough, objective description in clear English (6-9 sentences)"
    : "Write a concise, objective description in clear English (4-6 sentences) optimized for search indexing";

  const structuredChecklist = [
    "(1) Main subjects/objects & count: identify who or what appears, exact count, and key visual attributes.",
    "(2) General pose, expression & interaction: describe posture, orientation, facial expression, spatial positioning, and observable actions.",
    "(3) Clothing & props: describe outfits, colors/patterns of attire, and any items held or nearby.",
    "(4) Setting & composition: describe the indoor/outdoor environment, background elements, framing/camera angle (close-up, medium, wide), and visual style (photo, 3D, illustration, anime, screenshot, meme).",
    "(5) Dominant colors & lighting: note the primary color palette and lighting quality (natural daylight, warm indoor, studio, neon, low-light, shadows).",
    "(6) All visible text, captions, watermarks, or logos: transcribe exact readable text if present (skip if none).",
    "(7) End with a single line `Keywords (VN/EN): ...` containing 8-12 concise, high-recall search keywords in both Vietnamese and English.",
    "GROUNDING & LANGUAGE RULES: Describe strictly what is directly visible—do not speculate, invent unseen details, or add filler commentary. Write strictly in English (never output Chinese/CJK characters unless transcribing exact visible text).",
  ].join(" ");

  const mediaPrefix =
    media.kind === "video"
      ? "Inspect this video carefully (visuals, movement, and audio if present)."
      : media.kind === "gif-storyboard"
        ? "This image is a 2x2 storyboard of 4 sequential frames (top-left -> top-right -> bottom-left -> bottom-right) extracted evenly from an animated GIF; describe the full progression of movement across the 4 frames."
        : media.kind === "video-thumbnail"
          ? "This is a representative thumbnail frame extracted from a video."
          : "Inspect this image carefully.";

  const kindPrompt = `${mediaPrefix} ${lengthRule} covering: ${structuredChecklist}`;

  if (options?.question) {
    return isDetailed
      ? `Bạn đang xem trực tiếp tệp "${item.name}". Hãy quan sát thật kỹ mọi chi tiết nhìn thấy (đối tượng, tư thế tổng quát, trang phục, bối cảnh, ánh sáng, màu sắc, chữ xuất hiện) và TRẢ LỜI TRỰC TIẾP, KHÁCH QUAN, CHI TIẾT câu hỏi của người dùng bằng tiếng Việt tự nhiên (chỉ mô tả những gì thực sự thấy, TUYỆT ĐỐI KHÔNG bịa thêm hay chèn chữ Trung Quốc): "${options.question}"`
      : `File name: "${item.name}". ${kindPrompt}\nUser question (answer clearly): ${options.question}`;
  }
  return `File name: "${item.name}". ${kindPrompt}`;
}

async function captionMediaWithAi(
  item: DriveItem,
  media: LoadedMediaForAi,
  cfg: ResolvedAiConfig,
  options?: { detailed?: boolean; question?: string }
): Promise<string | null> {
  const isDetailed = Boolean(options?.detailed);
  const fullPrompt = buildMediaCaptionPrompt(item, media, options);
  const maxTokens = isDetailed ? 750 : 500;

  try {
    if (cfg.provider === "gemini") {
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(cfg.geminiModel)}:generateContent?key=${encodeURIComponent(cfg.geminiApiKey)}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            contents: [
              {
                parts: [
                  { text: fullPrompt },
                  {
                    inlineData: {
                      mimeType: media.mimeType,
                      data: media.base64,
                    },
                  },
                ],
              },
            ],
            generationConfig: { temperature: 0.2, maxOutputTokens: maxTokens },
          }),
        }
      );
      if (!res.ok) return null;
      const data = await res.json();
      const text: string =
        data?.candidates?.[0]?.content?.parts?.[0]?.text || "";
      return text.trim() || null;
    }

    if (cfg.provider === "openai" && media.mimeType.startsWith("image/")) {
      const openAiBase = (cfg.openAiBaseUrl || "https://api.openai.com/v1").replace(
        /\/$/,
        ""
      );
      const res = await fetch(`${openAiBase}/chat/completions`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${cfg.openAiApiKey}`,
          "ngrok-skip-browser-warning": "true",
        },
        signal: AbortSignal.timeout(90_000),
        body: JSON.stringify({
          model: cfg.openAiModel,
          max_tokens: maxTokens,
          temperature: 0.2,
          messages: [
            {
              role: "user",
              content: [
                { type: "text", text: fullPrompt },
                {
                  type: "image_url",
                  image_url: {
                    url: `data:${media.mimeType};base64,${media.base64}`,
                  },
                },
              ],
            },
          ],
        }),
      });
      if (!res.ok) return null;
      const data = await res.json();
      const text: string = data?.choices?.[0]?.message?.content || "";
      return text.trim() || null;
    }

    if (
      cfg.provider === "ollama" &&
      cfg.ollamaBaseUrl &&
      cfg.ollamaModel &&
      media.mimeType.startsWith("image/")
    ) {
      const candidateUrls: string[] = [];
      if (
        process.env.NODE_ENV !== "production" &&
        !cfg.ollamaBaseUrl.includes("127.0.0.1") &&
        !cfg.ollamaBaseUrl.includes("localhost")
      ) {
        // In local dev, prefer direct loopback before ngrok to avoid tunnel latency/timeouts
        candidateUrls.push("http://127.0.0.1:11434");
      }
      candidateUrls.push(cfg.ollamaBaseUrl);

      for (const baseUrl of candidateUrls) {
        try {
          const res = await fetch(`${baseUrl}/api/chat`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "ngrok-skip-browser-warning": "true",
            },
            body: JSON.stringify({
              model: cfg.ollamaModel,
              stream: false,
              options: {
                temperature: 0.2,
                num_predict: maxTokens,
              },
              messages: [
                {
                  role: "user",
                  content: fullPrompt,
                  images: [media.base64],
                },
              ],
            }),
            signal: AbortSignal.timeout(90000),
          });
          if (!res.ok) continue;
          const data = (await res.json()) as {
            message?: { content?: string };
          };
          const text = data?.message?.content?.trim();
          if (text) return text;
        } catch {
          // Try next candidate URL
        }
      }
      return null;
    }
  } catch {
    return null;
  }

  return null;
}

export async function analyzeAndIndexMediaBatch(
  userEmail: string,
  files: DriveItem[],
  mediaLoader: (item: DriveItem) => Promise<LoadedMediaForAi | null>,
  batchSize = 4,
  skipFileIds: string[] = []
): Promise<{
  totalMedia: number;
  alreadyCaptioned: number;
  analyzedNow: number;
  remaining: number;
  analyzedNames: string[];
  processedIds: string[];
  mode?: "voyage-multimodal" | "llm-caption";
  rateLimited?: boolean;
  error?: string;
}> {
  const cfg = await getResolvedAiConfig(userEmail);
  const useVoyageMultimodal = Boolean(
    cfg.voyageApiKey && /multimodal/i.test(cfg.voyageEmbedModel || "")
  );
  const supportsLlmVision =
    (cfg.provider === "gemini" && Boolean(cfg.geminiApiKey)) ||
    (cfg.provider === "openai" && Boolean(cfg.openAiApiKey)) ||
    (cfg.provider === "ollama" && Boolean(cfg.ollamaBaseUrl && cfg.ollamaModel));

  if (!useVoyageMultimodal && !supportsLlmVision) {
    throw new AiNotConfiguredError(
      "Tính năng quét nội dung Ảnh/Video cần Voyage Multimodal (voyage-multimodal-3.5), Gemini API hoặc OpenAI API."
    );
  }

  const embedModelKey = getEmbedModelKey(cfg);
  const mediaFiles = files.filter((f) => {
    if (f.isFolder || f.trashed) return false;
    const m = f.mimeType.toLowerCase();
    return (
      (m.startsWith("image/") && m !== "image/svg+xml") || m.startsWith("video/")
    );
  });

  // Generate rich text captions alongside Voyage Multimodal whenever Ollama or an OpenAI-compatible Vision model (e.g. JoyCaption / llama-server) is active
  const useOllamaVisionCaption = Boolean(
    (cfg.provider === "ollama" && cfg.ollamaBaseUrl && cfg.ollamaModel) ||
      (cfg.provider === "openai" && cfg.openAiApiKey && cfg.openAiModel)
  );
  const [captionedSet, existingExcerpts] = await Promise.all([
    supabaseStore.getCaptionedFileIds(
      userEmail,
      embedModelKey,
      useOllamaVisionCaption
    ),
    supabaseStore.getExistingExcerptsMap(userEmail),
  ]);
  const skipSet = new Set(skipFileIds);
  const pending = mediaFiles.filter(
    (f) => !captionedSet.has(f.id) && !skipSet.has(f.id)
  );
  // When Ollama Vision generates rich Vietnamese captions per image, keep batch at 2 to stay well under Vercel 60s timeout
  const maxBatch = useOllamaVisionCaption ? 2 : useVoyageMultimodal ? 16 : 6;
  const batch = pending.slice(0, Math.max(1, Math.min(batchSize, maxBatch)));
  const batchIds = batch.map((f) => f.id);

  // Fast, direct visual vector path: Voyage Multimodal 3.5 (and optionally enriched with Ollama Vision Vietnamese captions!)
  if (useVoyageMultimodal) {
    const loadedItems: Array<{
      file: DriveItem;
      media: LoadedMediaForAi | null;
      caption?: string | null;
    }> = [];

    if (useOllamaVisionCaption) {
      // Generate rich Vietnamese description per image using local Ollama Vision (e.g. qwen2.5vl:7b)
      for (const file of batch) {
        const media = await mediaLoader(file);
        const validMedia = media && media.base64 ? media : null;
        let caption: string | null = null;
        if (validMedia && validMedia.mimeType.startsWith("image/")) {
          caption = await captionMediaWithAi(file, validMedia, cfg);
        }
        loadedItems.push({ file, media: validMedia, caption });
      }
    } else {
      await Promise.all(
        batch.map(async (file) => {
          const media = await mediaLoader(file);
          loadedItems.push({
            file,
            media: media && media.base64 ? media : null,
            caption: null,
          });
        })
      );
    }

    if (loadedItems.length === 0) {
      return {
        totalMedia: mediaFiles.length,
        alreadyCaptioned: mediaFiles.length - pending.length,
        analyzedNow: 0,
        remaining: 0,
        analyzedNames: [],
        processedIds: batchIds,
        mode: "voyage-multimodal",
      };
    }

    if (
      useOllamaVisionCaption &&
      loadedItems.some((x) => x.media?.mimeType.startsWith("image/")) &&
      loadedItems.every((x) => !x.caption)
    ) {
      return {
        totalMedia: mediaFiles.length,
        alreadyCaptioned: mediaFiles.length - pending.length,
        analyzedNow: 0,
        remaining: pending.length,
        analyzedNames: [],
        processedIds: [],
        mode: "voyage-multimodal",
        error:
          "Ollama Vision không phản hồi (kiểm tra Ollama & ngrok đang chạy).",
      };
    }

    const ALLOWED_IMAGE_MIMES = new Set([
      "image/jpeg",
      "image/png",
      "image/webp",
      "image/gif",
    ]);

    const inputs = loadedItems.map(({ file, media, caption }) => {
      const cleanMime = media ? media.mimeType.split(";")[0].trim().toLowerCase() : "";
      const bestCaption = caption || existingExcerpts.get(file.id) || null;
      const docText = bestCaption
        ? buildFileDocumentText({ ...file, previewContent: bestCaption })
        : buildFileDocumentText(file);
      if (media && ALLOWED_IMAGE_MIMES.has(cleanMime)) {
        return {
          content: [
            { type: "text", text: docText },
            {
              type: "image_base64",
              image_base64: `data:${cleanMime};base64,${media.base64}`,
            },
          ],
        };
      }
      // Fallback to text-only input if thumbnail isn't available so progress never stalls
      return {
        content: [{ type: "text", text: docText }],
      };
    });

    const res = await fetch("https://api.voyageai.com/v1/multimodalembeddings", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${cfg.voyageApiKey}`,
      },
      body: JSON.stringify({
        model: cfg.voyageEmbedModel || "voyage-multimodal-3.5",
        input_type: "document",
        output_dimension: EMBED_DIMENSIONS,
        inputs,
      }),
    });

    if (!res.ok) {
      const errData = (await res.json().catch(() => ({}))) as {
        detail?: string;
        error?: { message?: string };
      };
      return {
        totalMedia: mediaFiles.length,
        alreadyCaptioned: mediaFiles.length - pending.length,
        analyzedNow: 0,
        remaining: pending.length,
        analyzedNames: [],
        processedIds: [],
        mode: "voyage-multimodal",
        rateLimited:
          res.status === 429 ||
          res.status === 502 ||
          res.status === 503 ||
          res.status === 504,
        error:
          errData?.detail ||
          errData?.error?.message ||
          `Voyage Multimodal lỗi (${res.status})`,
      };
    }

    const data = (await res.json()) as {
      data?: Array<{ index: number; embedding: number[] }>;
    };
    const sorted = (data.data || []).sort((a, b) => a.index - b.index);
    const vectors = sorted.map((d) => d.embedding);

    let upserted = 0;
    if (vectors.length === loadedItems.length) {
      upserted = await supabaseStore.upsertDriveEmbeddings(
        userEmail,
        embedModelKey,
        loadedItems.map(({ file, media, caption }, i) => {
          const preserved = caption || existingExcerpts.get(file.id);
          return {
            fileId: file.id,
            modifiedTime: file.modifiedTime,
            name: file.name,
            mimeType: file.mimeType,
            size: file.size,
            starred: file.starred,
            trashed: file.trashed,
            contentExcerpt: preserved
              ? preserved
              : media
                ? `[Voyage Multimodal Visual Vector · ${media.kind || "media"}]`
                : `[Voyage Multimodal Text Vector]`,
            embedding: vectors[i],
          };
        })
      );
    }

    return {
      totalMedia: mediaFiles.length,
      alreadyCaptioned: mediaFiles.length - pending.length,
      analyzedNow: upserted,
      remaining: Math.max(0, pending.length - batch.length),
      analyzedNames: loadedItems.map((r) => r.file.name),
      processedIds: batchIds,
      mode: "voyage-multimodal",
    };
  }

  const captionedRows: Array<{ file: DriveItem; caption: string }> = [];

  for (const file of batch) {
    const media = await mediaLoader(file);
    if (!media) continue;
    const caption = await captionMediaWithAi(file, media, cfg);
    if (caption) {
      captionedRows.push({ file, caption });
    }
  }

  if (captionedRows.length > 0) {
    const textsToEmbed = captionedRows.map(({ file, caption }) =>
      buildFileDocumentText({ ...file, previewContent: caption })
    );
    const vectors = await computeEmbeddings(textsToEmbed, cfg);

    if (vectors && vectors.length === captionedRows.length) {
      await supabaseStore.upsertDriveEmbeddings(
        userEmail,
        embedModelKey,
        captionedRows.map(({ file, caption }, i) => ({
          fileId: file.id,
          modifiedTime: file.modifiedTime,
          name: file.name,
          mimeType: file.mimeType,
          size: file.size,
          starred: file.starred,
          trashed: file.trashed,
          contentExcerpt: caption,
          embedding: vectors[i],
        }))
      );
    }
  }

  return {
    totalMedia: mediaFiles.length,
    alreadyCaptioned: mediaFiles.length - pending.length,
    analyzedNow: captionedRows.length,
    remaining: Math.max(0, pending.length - batch.length),
    analyzedNames: captionedRows.map((r) => r.file.name),
    processedIds: batchIds,
    mode: "llm-caption",
  };
}

/**
 * Automatically indexes newly uploaded files into Supabase pgvector (metadata + text chunks + media vision caption).
 * Designed to run right after POST /api/drive/files via Next.js `after()` without blocking the upload response.
 */
export async function syncUploadedFilesToIndex(
  userEmail: string,
  uploadedItems: DriveItem[],
  options: {
    contentLoader: (item: DriveItem) => Promise<string | null>;
    mediaLoader: (item: DriveItem) => Promise<LoadedMediaForAi | null>;
  }
): Promise<{ indexedMetadata: number; analyzedMedia: number }> {
  if (!userEmail || uploadedItems.length === 0 || !supabaseStore.isConfigured()) {
    return { indexedMetadata: 0, analyzedMedia: 0 };
  }

  let indexedMetadata = 0;
  let analyzedMedia = 0;

  try {
    const metaStats = await syncDriveEmbeddingsIndex(
      userEmail,
      uploadedItems,
      Math.max(10, uploadedItems.length),
      { contentLoader: options.contentLoader }
    );
    indexedMetadata = metaStats.newlyIndexed;
  } catch (err) {
    console.warn("[syncUploadedFilesToIndex] metadata sync skipped:", err);
  }

  const mediaItems = uploadedItems.filter((f) => {
    if (f.isFolder || f.trashed) return false;
    const m = f.mimeType.toLowerCase();
    return (
      (m.startsWith("image/") && m !== "image/svg+xml") || m.startsWith("video/")
    );
  });

  if (mediaItems.length > 0) {
    try {
      const mediaStats = await analyzeAndIndexMediaBatch(
        userEmail,
        mediaItems,
        options.mediaLoader,
        Math.min(4, mediaItems.length)
      );
      analyzedMedia = mediaStats.analyzedNow;
    } catch (err) {
      console.warn("[syncUploadedFilesToIndex] media sync skipped:", err);
    }
  }

  return { indexedMetadata, analyzedMedia };
}

const EXCERPT_DETAIL_MARKER = "\n[Chi tiết bổ sung]: ";
const MAX_MERGED_EXCERPT_CHARS = 2500;

/**
 * Merges a targeted detailed Q&A answer into an existing base description instead of overwriting it,
 * preserving the original summary + VN/EN keywords. Only overwrites when there is no base description
 * or the user explicitly asks to re-scan from scratch.
 */
export function mergeDetailedExcerpt(
  existing: string | undefined,
  newCaption: string,
  options: { question?: string; forceOverwrite?: boolean } = {}
): string {
  const cleanNew = newCaption.trim();
  if (!cleanNew) return existing?.trim() || "";

  const cleanExisting = existing?.trim() || "";
  const wantsFreshRescan = Boolean(
    options.forceOverwrite ||
      !options.question ||
      /quét lại|quet lai|mô tả lại từ đầu|mo ta lai tu dau|re-?scan/i.test(
        options.question
      )
  );

  if (
    !cleanExisting ||
    cleanExisting.startsWith("[Voyage Multimodal") ||
    wantsFreshRescan
  ) {
    return cleanNew.slice(0, MAX_MERGED_EXCERPT_CHARS);
  }

  if (cleanExisting.includes(cleanNew.slice(0, 80))) {
    return cleanExisting;
  }

  const combined = `${cleanExisting}${EXCERPT_DETAIL_MARKER}${cleanNew}`;
  if (combined.length <= MAX_MERGED_EXCERPT_CHARS) {
    return combined;
  }

  // Keep base description intact (up to 1500 chars) + newest detailed note so excerpt stays bounded
  const markerIdx = cleanExisting.indexOf(EXCERPT_DETAIL_MARKER);
  const basePart = (
    markerIdx >= 0 ? cleanExisting.slice(0, markerIdx) : cleanExisting
  ).slice(0, 1500);
  const budgetForDetail = Math.max(
    200,
    MAX_MERGED_EXCERPT_CHARS - basePart.length - EXCERPT_DETAIL_MARKER.length
  );
  return `${basePart}${EXCERPT_DETAIL_MARKER}${cleanNew.slice(0, budgetForDetail)}`;
}

/**
 * Helper for the Tool-Calling Agent: inspects a single file's real content (text/code/Docs/PDF/image/video)
 * and caches the extracted description into Supabase pgvector when available.
 */
export async function inspectSingleFileForAgent(params: {
  file: DriveItem;
  userEmail?: string;
  question?: string;
  detailed?: boolean;
  contentLoader: (item: DriveItem) => Promise<string | null>;
  mediaLoader: (item: DriveItem) => Promise<LoadedMediaForAi | null>;
}): Promise<{ content: string; source: string }> {
  const { file, userEmail, question, detailed, contentLoader, mediaLoader } = params;
  const cfg = await getResolvedAiConfig(userEmail);
  const embedModelKey = getEmbedModelKey(cfg);

  // 1. Try text/code/Google Docs/Sheets content first
  const text = await contentLoader(file);
  if (text) {
    if (userEmail && supabaseStore.isConfigured()) {
      supabaseStore
        .updateContentExcerpt(userEmail, embedModelKey, file.id, text)
        .catch(() => {});
      if (estimateTokenCount(text) > DEFAULT_CHUNK_MAX_TOKENS) {
        const chunks = buildFileChunksForEmbedding(file, text);
        if (chunks.length > 1) {
          computeEmbeddings(chunks, cfg, "RETRIEVAL_DOCUMENT")
            .then((vecs) => {
              if (!vecs || vecs.length !== chunks.length) return;
              return supabaseStore.upsertDriveChunks(
                userEmail,
                embedModelKey,
                chunks.map((chunkText, chunkIndex) => ({
                  fileId: file.id,
                  chunkIndex,
                  modifiedTime: file.modifiedTime,
                  mimeType: file.mimeType,
                  trashed: file.trashed,
                  chunkText,
                  embedding: vecs[chunkIndex],
                }))
              );
            })
            .catch(() => {});
        }
      }
    }
    return { content: text.slice(0, 12000), source: "text-content" };
  }

  // 2. Fetch existing saved description (scoped to this single fileId)
  let savedExcerpt: string | undefined;
  if (userEmail && supabaseStore.isConfigured()) {
    const existingExcerpts = await supabaseStore.getExistingExcerptsMap(
      userEmail,
      [file.id]
    );
    savedExcerpt = existingExcerpts.get(file.id);
    if (!detailed && savedExcerpt) {
      return {
        content: question
          ? `Mô tả đã lưu của tệp "${file.name}": ${savedExcerpt}`
          : savedExcerpt,
        source: "saved-description",
      };
    }
  }

  // 3. Try multimodal media (image, video <= 15MB, video thumbnail, PDF <= 10MB)
  const media = await mediaLoader(file);
  if (media) {
    const caption = await captionMediaWithAi(file, media, cfg, {
      detailed,
      question,
    });
    if (caption) {
      // Cache into pgvector: append detailed Q&A note onto existing base description instead of wiping it
      if (userEmail && supabaseStore.isConfigured()) {
        const mergedExcerpt = mergeDetailedExcerpt(savedExcerpt, caption, {
          question,
        });
        const vecs = await computeEmbeddings(
          [buildFileDocumentText({ ...file, previewContent: mergedExcerpt })],
          cfg
        );
        if (vecs && vecs[0]?.length === EMBED_DIMENSIONS) {
          await supabaseStore.upsertDriveEmbeddings(userEmail, embedModelKey, [
            {
              fileId: file.id,
              modifiedTime: file.modifiedTime,
              name: file.name,
              mimeType: file.mimeType,
              size: file.size,
              starred: file.starred,
              trashed: file.trashed,
              contentExcerpt: mergedExcerpt,
              embedding: vecs[0],
            },
          ]);
        }
      }
      return {
        content: question
          ? `Mô tả nội dung (${media.kind || "media"}): ${caption}`
          : caption,
        source: media.kind || "media",
      };
    }
  }

  return {
    content: `Không thể đọc nội dung nhị phân của tệp "${file.name}" (${file.mimeType}, ${(file.size / (1024 * 1024)).toFixed(2)} MB). Chỉ có metadata.`,
    source: "metadata-only",
  };
}

/**
 * Updates a file's stored description (content_excerpt) in Supabase pgvector
 * and immediately re-embeds it with the active embedding model so search reflects the correction.
 */
export async function updateFileDescriptionForAgent(params: {
  file: DriveItem;
  userEmail?: string;
  description: string;
}): Promise<{ ok: boolean; embedModel?: string; error?: string }> {
  const { file, userEmail, description } = params;
  const cleanDesc = description.trim();
  if (!cleanDesc) {
    return { ok: false, error: "Nội dung mô tả mới không được để trống." };
  }
  if (!userEmail || !supabaseStore.isConfigured()) {
    return {
      ok: false,
      error: "Cần đăng nhập Google Drive và cấu hình Supabase để lưu mô tả tệp.",
    };
  }

  const cfg = await getResolvedAiConfig(userEmail);
  const embedModelKey = getEmbedModelKey(cfg);
  const vecs = await computeEmbeddings(
    [buildFileDocumentText({ ...file, previewContent: cleanDesc })],
    cfg,
    "RETRIEVAL_DOCUMENT"
  );

  if (vecs && vecs[0]?.length === EMBED_DIMENSIONS) {
    await supabaseStore.upsertDriveEmbeddings(userEmail, embedModelKey, [
      {
        fileId: file.id,
        modifiedTime: file.modifiedTime,
        name: file.name,
        mimeType: file.mimeType,
        size: file.size,
        starred: file.starred,
        trashed: file.trashed,
        contentExcerpt: cleanDesc,
        embedding: vecs[0],
      },
    ]);
  } else {
    await supabaseStore.updateContentExcerpt(
      userEmail,
      embedModelKey,
      file.id,
      cleanDesc
    );
  }

  return { ok: true, embedModel: embedModelKey };
}
