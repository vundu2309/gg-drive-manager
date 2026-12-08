import { NextResponse } from "next/server";
import { getStoredGoogleSession } from "@/lib/auth";
import { driveService } from "@/lib/drive-service";
import { supabaseStore } from "@/lib/supabase-store";
import {
  AiNotConfiguredError,
  syncDriveEmbeddingsIndex,
} from "@/lib/ai-search";

export async function POST() {
  try {
    const session = await getStoredGoogleSession();
    const userEmail = session?.user?.email;

    if (!userEmail) {
      return NextResponse.json(
        { error: "Cần đăng nhập Google Drive để đồng bộ AI Vector Index." },
        { status: 401 }
      );
    }

    if (!supabaseStore.isConfigured()) {
      return NextResponse.json(
        { error: "Chưa cấu hình Supabase để lưu Vector Index." },
        { status: 400 }
      );
    }

    const files = await driveService.getSearchableFiles(false);
    const stats = await syncDriveEmbeddingsIndex(userEmail, files);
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
