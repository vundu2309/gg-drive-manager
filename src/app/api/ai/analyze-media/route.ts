// Access policy: requires an authenticated, active user (401 unauthenticated, 403 disabled).
// Analyzes and indexes media strictly for the authenticated user's own personal Google Drive.
import { NextRequest, NextResponse } from "next/server";
import { getResolvedAiConfig } from "@/lib/ai-config";
import {
  getAuthenticatedOAuthClientForUser,
  getUserHistoryKey,
  requireUser,
} from "@/lib/auth";
import { driveService } from "@/lib/drive-service";
import { supabaseStore } from "@/lib/supabase-store";
import {
  AiNotConfiguredError,
  analyzeAndIndexMediaBatch,
} from "@/lib/ai-search";

export async function POST(request: NextRequest) {
  try {
    const auth = await requireUser();
    if (!auth.ok) {
      return NextResponse.json({ error: auth.error }, { status: auth.status });
    }

    const userKey = getUserHistoryKey(auth.user);
    const oauthClient = await getAuthenticatedOAuthClientForUser(userKey);
    if (!oauthClient) {
      return NextResponse.json(
        { error: "Chưa kết nối Google Drive cá nhân để quét nội dung Ảnh/Video." },
        { status: 400 }
      );
    }
    const userEmail = userKey;

    if (!supabaseStore.isConfigured()) {
      return NextResponse.json(
        { error: "Chưa cấu hình Supabase để lưu kết quả phân tích media." },
        { status: 400 }
      );
    }

    const body = (await request.json().catch(() => ({}))) as {
      batchSize?: number;
      skipFileIds?: string[];
    };
    const batchSize =
      typeof body.batchSize === "number" ? body.batchSize : 4;
    const skipFileIds = Array.isArray(body.skipFileIds)
      ? body.skipFileIds.filter((id): id is string => typeof id === "string")
      : [];

    const cfg = await getResolvedAiConfig(userEmail);
    const useVoyageMultimodal = Boolean(
      cfg.voyageApiKey && /multimodal/i.test(cfg.voyageEmbedModel || "")
    );
    // Use clean JPEG video thumbnails for Voyage Multimodal, Ollama, and OpenAI
    // (avoids MP2T/codec/size rejections from raw .TS.mp4 videos and is 10x faster)
    const preferVideoThumbnail =
      useVoyageMultimodal ||
      cfg.provider === "ollama" ||
      cfg.provider === "openai";

    const files = await driveService.getSearchableFiles(false);
    const stats = await analyzeAndIndexMediaBatch(
      userEmail,
      files,
      (item) => driveService.readMediaForAi(item, { preferVideoThumbnail }),
      batchSize,
      skipFileIds
    );

    if (stats.error) {
      return NextResponse.json(stats, {
        status: stats.rateLimited ? 429 : 400,
      });
    }

    return NextResponse.json(stats);
  } catch (err) {
    if (err instanceof AiNotConfiguredError) {
      return NextResponse.json(
        { code: "AI_NOT_CONFIGURED", error: err.message },
        { status: 400 }
      );
    }
    console.error("POST /api/ai/analyze-media error:", err);
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? err.message
            : "Không thể phân tích nội dung Ảnh/Video.",
      },
      { status: 500 }
    );
  }
}
