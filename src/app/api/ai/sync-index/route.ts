// Access policy: requires an authenticated, active admin user (401 unauthenticated, 403 disabled or non-admin).
import { NextRequest, NextResponse } from "next/server";
import { getMasterDriveOwnerEmail, requireUser } from "@/lib/auth";
import { driveService } from "@/lib/drive-service";
import { supabaseStore } from "@/lib/supabase-store";
import {
  AiNotConfiguredError,
  syncDriveEmbeddingsIndex,
} from "@/lib/ai-search";

export async function POST(request: NextRequest) {
  try {
    const auth = await requireUser();
    if (!auth.ok) {
      return NextResponse.json({ error: auth.error }, { status: auth.status });
    }
    if (auth.user.role !== "admin") {
      return NextResponse.json(
        { error: "Chỉ quản trị viên mới có quyền đồng bộ AI Vector Index." },
        { status: 403 }
      );
    }

    const userEmail = await getMasterDriveOwnerEmail();
    if (!userEmail) {
      return NextResponse.json(
        { error: "Chưa kết nối Master Google Drive để đồng bộ AI Vector Index." },
        { status: 400 }
      );
    }

    if (!supabaseStore.isConfigured()) {
      return NextResponse.json(
        { error: "Chưa cấu hình Supabase để lưu Vector Index." },
        { status: 400 }
      );
    }

    let batchSize = 80;
    try {
      const body = (await request.json()) as { batchSize?: number };
      if (typeof body?.batchSize === "number" && body.batchSize > 0) {
        batchSize = Math.max(10, Math.min(120, Math.round(body.batchSize)));
      }
    } catch {
      // Empty body is fine -> default 80
    }

    const files = await driveService.getSearchableFiles(false);
    const stats = await syncDriveEmbeddingsIndex(userEmail, files, batchSize);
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
    console.error("POST /api/ai/sync-index error:", err);
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? err.message
            : "Không thể đồng bộ AI Vector Index.",
      },
      { status: 500 }
    );
  }
}
