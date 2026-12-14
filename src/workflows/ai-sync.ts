import { sleep } from "workflow";
import { getResolvedAiConfig } from "@/lib/ai-config";
import {
  analyzeAndIndexMediaBatch,
  syncDriveEmbeddingsIndex,
} from "@/lib/ai-search";
import { driveService } from "@/lib/drive-service";
import { supabaseStore } from "@/lib/supabase-store";
import type { DriveItem } from "@/types/drive";

/**
 * Cap inline file snapshot passed across workflow steps to stay safely under
 * Vercel Workflow step payload limits (~1 MB). Drives above this size fall back
 * to per-step `driveService.getSearchableFiles` (which still uses `searchableFilesCache`).
 */
const MAX_WORKFLOW_INLINE_FILES = 2000;

interface DriveSnapshotResult {
  inline: boolean;
  totalFiles: number;
  files: DriveItem[];
  mediaFiles: DriveItem[];
  error?: string;
}

interface MetadataStepResult {
  cancelled: boolean;
  totalFiles: number;
  synced: number;
  remaining: number;
  rateLimited: boolean;
  error?: string;
}

interface MediaStepResult {
  cancelled: boolean;
  totalMedia: number;
  alreadyCaptioned: number;
  analyzedNow: number;
  remaining: number;
  processedIds: string[];
  rateLimited: boolean;
  error?: string;
}

async function stepFetchSearchableFiles(
  userEmail: string
): Promise<DriveSnapshotResult> {
  "use step";
  console.log(`[aiSyncWorkflow] stepFetchSearchableFiles start for ${userEmail}`);

  const files = await driveService.getSearchableFiles(false, { userEmail });
  if (files.length === 0) {
    return {
      inline: false,
      totalFiles: 0,
      files: [],
      mediaFiles: [],
      error:
        "Không thể đọc danh sách Google Drive (phiên Google có thể đã hết hạn, hãy đăng nhập lại).",
    };
  }

  if (files.length > MAX_WORKFLOW_INLINE_FILES) {
    console.log(
      `[aiSyncWorkflow] Drive has ${files.length} files (> ${MAX_WORKFLOW_INLINE_FILES}); steps will use searchableFilesCache fallback`
    );
    return {
      inline: false,
      totalFiles: files.length,
      files: [],
      mediaFiles: [],
    };
  }

  const mediaFiles = files.filter((f) => {
    if (f.isFolder || f.trashed) return false;
    const m = f.mimeType.toLowerCase();
    return (
      (m.startsWith("image/") && m !== "image/svg+xml") || m.startsWith("video/")
    );
  });

  console.log(
    `[aiSyncWorkflow] stepFetchSearchableFiles cached ${files.length} files (${mediaFiles.length} media) in workflow state`
  );

  return {
    inline: true,
    totalFiles: files.length,
    files,
    mediaFiles,
  };
}

async function stepSyncMetadataBatch(
  userEmail: string,
  preloadedFiles?: DriveItem[]
): Promise<MetadataStepResult> {
  "use step";
  console.log(`[aiSyncWorkflow] stepSyncMetadataBatch start for ${userEmail}`);

  const job = await supabaseStore.getAiSyncJob(userEmail);
  if (job?.status === "cancelled") {
    return {
      cancelled: true,
      totalFiles: job.totalFiles,
      synced: job.syncedFiles,
      remaining: 0,
      rateLimited: false,
    };
  }

  const files =
    preloadedFiles && preloadedFiles.length > 0
      ? preloadedFiles
      : await driveService.getSearchableFiles(false, { userEmail });
  if (files.length === 0) {
    return {
      cancelled: false,
      totalFiles: 0,
      synced: 0,
      remaining: 0,
      rateLimited: false,
      error: "Không thể đọc danh sách Google Drive (phiên Google có thể đã hết hạn, hãy đăng nhập lại).",
    };
  }

  const stats = await syncDriveEmbeddingsIndex(userEmail, files, 80, {
    contentLoader: (item) =>
      driveService.readFileContentForAi(item, { userEmail, maxChars: 40_000 }),
  });

  const doneCount = Math.max(0, stats.totalFiles - stats.remaining);
  const pct =
    stats.totalFiles > 0
      ? Math.max(4, Math.min(40, Math.round((doneCount / stats.totalFiles) * 40)))
      : 40;

  await supabaseStore.upsertAiSyncJob(userEmail, {
    status: "running",
    stage: "metadata",
    percent: pct,
    totalFiles: stats.totalFiles,
    syncedFiles: doneCount,
    message: stats.rateLimited
      ? `Chờ giới hạn tốc độ Voyage AI... (${doneCount}/${stats.totalFiles} tệp)`
      : `Đang đồng bộ chỉ mục metadata (${doneCount}/${stats.totalFiles} tệp)...`,
    error: null,
  });

  console.log(
    `[aiSyncWorkflow] stepSyncMetadataBatch done: ${doneCount}/${stats.totalFiles}, remaining=${stats.remaining}, rateLimited=${Boolean(stats.rateLimited)}`
  );

  return {
    cancelled: false,
    totalFiles: stats.totalFiles,
    synced: doneCount,
    remaining: stats.remaining,
    rateLimited: Boolean(stats.rateLimited),
    error: stats.error,
  };
}

async function stepAnalyzeMediaBatch(
  userEmail: string,
  skipFileIds: string[],
  preloadedMediaFiles?: DriveItem[]
): Promise<MediaStepResult> {
  "use step";
  console.log(
    `[aiSyncWorkflow] stepAnalyzeMediaBatch start for ${userEmail}, skipCount=${skipFileIds.length}`
  );

  const job = await supabaseStore.getAiSyncJob(userEmail);
  if (job?.status === "cancelled") {
    return {
      cancelled: true,
      totalMedia: job.totalMedia,
      alreadyCaptioned: job.analyzedMedia,
      analyzedNow: 0,
      remaining: 0,
      processedIds: [],
      rateLimited: false,
    };
  }

  const cfg = await getResolvedAiConfig(userEmail);
  const useVoyageMultimodal = Boolean(
    cfg.voyageApiKey && /multimodal/i.test(cfg.voyageEmbedModel || "")
  );
  const preferVideoThumbnail =
    useVoyageMultimodal ||
    cfg.provider === "ollama" ||
    cfg.provider === "openai";

  const files =
    preloadedMediaFiles !== undefined
      ? preloadedMediaFiles
      : await driveService.getSearchableFiles(false, { userEmail });
  if (files.length === 0) {
    if (preloadedMediaFiles !== undefined) {
      return {
        cancelled: false,
        totalMedia: 0,
        alreadyCaptioned: 0,
        analyzedNow: 0,
        remaining: 0,
        processedIds: [],
        rateLimited: false,
      };
    }
    return {
      cancelled: false,
      totalMedia: 0,
      alreadyCaptioned: 0,
      analyzedNow: 0,
      remaining: 0,
      processedIds: [],
      rateLimited: false,
      error: "Không thể đọc danh sách Google Drive trong tác vụ nền.",
    };
  }

  const stats = await analyzeAndIndexMediaBatch(
    userEmail,
    files,
    (item) =>
      driveService.readMediaForAi(item, {
        preferVideoThumbnail,
        userEmail,
      }),
    2,
    skipFileIds
  );

  const doneMedia = Math.min(
    stats.totalMedia,
    stats.alreadyCaptioned + stats.analyzedNow
  );
  const pct =
    stats.totalMedia > 0
      ? Math.max(40, Math.min(99, 40 + Math.round((doneMedia / stats.totalMedia) * 59)))
      : 100;

  await supabaseStore.upsertAiSyncJob(userEmail, {
    status: "running",
    stage: "media",
    percent: pct,
    totalMedia: stats.totalMedia,
    analyzedMedia: doneMedia,
    message: stats.rateLimited
      ? `Chờ giới hạn tốc độ Voyage AI... (${doneMedia}/${stats.totalMedia} ảnh/video)`
      : `Đang phân tích ảnh/video trên server (${doneMedia}/${stats.totalMedia})...`,
    error: null,
  });

  console.log(
    `[aiSyncWorkflow] stepAnalyzeMediaBatch done: ${doneMedia}/${stats.totalMedia}, analyzedNow=${stats.analyzedNow}, remaining=${stats.remaining}, rateLimited=${Boolean(stats.rateLimited)}`
  );

  return {
    cancelled: false,
    totalMedia: stats.totalMedia,
    alreadyCaptioned: stats.alreadyCaptioned,
    analyzedNow: stats.analyzedNow,
    remaining: stats.remaining,
    processedIds: stats.processedIds || [],
    rateLimited: Boolean(stats.rateLimited),
    error: stats.error,
  };
}

async function stepPruneOrphanEmbeddings(
  userEmail: string,
  validFileIds: string[]
): Promise<number> {
  "use step";
  if (validFileIds.length === 0) return 0;
  const pruned = await supabaseStore.pruneOrphanEmbeddings(
    userEmail,
    validFileIds
  );
  if (pruned > 0) {
    console.log(
      `[aiSyncWorkflow] Pruned ${pruned} orphan embeddings/chunks for ${userEmail}`
    );
  }
  return pruned;
}

async function stepFinalizeSyncJob(
  userEmail: string,
  status: "completed" | "failed" | "cancelled",
  message: string,
  error?: string | null
): Promise<void> {
  "use step";
  console.log(
    `[aiSyncWorkflow] stepFinalizeSyncJob for ${userEmail}: status=${status}, message=${message}`
  );
  await supabaseStore.upsertAiSyncJob(userEmail, {
    status,
    stage: status === "completed" ? "done" : status,
    percent: status === "completed" ? 100 : undefined,
    message,
    error: error ?? null,
  });
}

/**
 * Durable server-side AI Sync Workflow (runs independently of the browser tab).
 * Stage 1 (0% -> 40%): Metadata vector indexing in 80-file batches.
 * Stage 2 (40% -> 100%): Visual / Ollama Vision captioning + Voyage Multimodal 3.5 indexing.
 */
export async function aiSyncWorkflow(userEmail: string) {
  "use workflow";
  console.log(`[aiSyncWorkflow] Started durable sync for ${userEmail}`);

  // Fetch Drive file list ONCE per workflow run (instead of re-listing in every batch step)
  const snapshot = await stepFetchSearchableFiles(userEmail);
  if (snapshot.error) {
    await stepFinalizeSyncJob(userEmail, "failed", snapshot.error, snapshot.error);
    return { status: "failed", error: snapshot.error };
  }

  const inlineFiles = snapshot.inline ? snapshot.files : undefined;
  const inlineMediaFiles = snapshot.inline ? snapshot.mediaFiles : undefined;

  // Stage 1: Metadata vector indexing
  let metaRetries = 0;
  for (let round = 0; round < 120; round++) {
    const res = await stepSyncMetadataBatch(userEmail, inlineFiles);
    if (res.cancelled) {
      await stepFinalizeSyncJob(userEmail, "cancelled", "Đã dừng đồng bộ theo yêu cầu.");
      return { status: "cancelled" };
    }
    if (res.rateLimited) {
      metaRetries++;
      if (metaRetries > 12) {
        await stepFinalizeSyncJob(
          userEmail,
          "failed",
          "Voyage AI giới hạn tốc độ quá lâu ở bước metadata.",
          res.error || "Rate limited"
        );
        return { status: "failed" };
      }
      await sleep("22s");
      continue;
    }
    if (res.error) {
      await stepFinalizeSyncJob(userEmail, "failed", res.error, res.error);
      return { status: "failed", error: res.error };
    }
    metaRetries = 0;
    if (res.remaining <= 0) break;
  }

  // Stage 2: Visual / Ollama Vision media analysis
  const skipFileIds: string[] = [];
  let mediaRetries = 0;
  let noProgressStreak = 0;
  let lastTotalMedia = 0;
  let lastDoneMedia = 0;

  if (inlineMediaFiles && inlineMediaFiles.length === 0) {
    await stepFinalizeSyncJob(
      userEmail,
      "completed",
      "Hoàn tất đồng bộ nền trên server: 0/0 ảnh/video đã sẵn sàng trong pgvector."
    );
    return { status: "completed", analyzed: 0, totalMedia: 0 };
  }

  for (let round = 0; round < 2500; round++) {
    const res = await stepAnalyzeMediaBatch(
      userEmail,
      skipFileIds,
      inlineMediaFiles
    );
    if (res.cancelled) {
      await stepFinalizeSyncJob(userEmail, "cancelled", "Đã dừng đồng bộ theo yêu cầu.");
      return { status: "cancelled" };
    }

    lastTotalMedia = res.totalMedia;
    lastDoneMedia = Math.min(
      res.totalMedia,
      res.alreadyCaptioned + res.analyzedNow
    );

    if (res.rateLimited) {
      mediaRetries++;
      if (mediaRetries > 15) {
        await stepFinalizeSyncJob(
          userEmail,
          "failed",
          `Tạm dừng do Voyage AI quá tải (${lastDoneMedia}/${lastTotalMedia}).`,
          res.error || "Rate limited"
        );
        return { status: "failed" };
      }
      await sleep("15s");
      continue;
    }

    if (res.error) {
      await stepFinalizeSyncJob(userEmail, "failed", res.error, res.error);
      return { status: "failed", error: res.error };
    }

    mediaRetries = 0;
    for (const id of res.processedIds) {
      if (!skipFileIds.includes(id)) {
        skipFileIds.push(id);
      }
    }

    if (res.analyzedNow === 0) {
      noProgressStreak++;
      if (noProgressStreak >= 2) break;
    } else {
      noProgressStreak = 0;
    }

    if (res.remaining <= 0) break;
  }

  // Prune orphan embeddings/chunks for files deleted outside DriveFlow
  if (inlineFiles && inlineFiles.length > 0) {
    await stepPruneOrphanEmbeddings(
      userEmail,
      inlineFiles.map((f) => f.id)
    );
  }

  await stepFinalizeSyncJob(
    userEmail,
    "completed",
    `Hoàn tất đồng bộ nền trên server: ${lastDoneMedia}/${lastTotalMedia} ảnh/video đã sẵn sàng trong pgvector.`
  );

  console.log(
    `[aiSyncWorkflow] Completed durable sync for ${userEmail}: ${lastDoneMedia}/${lastTotalMedia}`
  );
  return { status: "completed", analyzed: lastDoneMedia, totalMedia: lastTotalMedia };
}
