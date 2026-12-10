// Access policy: requires an authenticated, active workspace user (admin or approved member).
// Unauthenticated requests receive 401; disabled accounts receive 403.
import { NextRequest, NextResponse } from "next/server";
import {
  getMasterDriveOwnerEmail,
  getUserHistoryKey,
  requireUser,
} from "@/lib/auth";
import { driveService } from "@/lib/drive-service";
import { supabaseStore } from "@/lib/supabase-store";
import {
  AiNotConfiguredError,
  runRealAiSearch,
  type AiConversationTurnInput,
} from "@/lib/ai-search";

export async function POST(request: NextRequest) {
  try {
    const auth = await requireUser();
    if (!auth.ok) {
      return NextResponse.json({ error: auth.error }, { status: auth.status });
    }
    const user = auth.user;

    const body = (await request.json()) as {
      query?: string;
      history?: AiConversationTurnInput[];
      contextFileIds?: string[];
    };
    const query = (body.query || "").trim();

    if (!query) {
      return NextResponse.json(
        { error: "Vui lòng nhập câu hỏi hoặc mô tả tệp cần tìm." },
        { status: 400 }
      );
    }

    const ownerEmail = await getMasterDriveOwnerEmail();
    const userEmail = ownerEmail || user.email;
    const historyKey = getUserHistoryKey(user);

    const includeTrash = /thùng rác|thung rac|đã xóa|da xoa|trash/i.test(query);
    const files = await driveService.getSearchableFiles(includeTrash);
    const result = await runRealAiSearch(query, files, {
      userEmail,
      history: Array.isArray(body.history) ? body.history : [],
      contextFileIds: Array.isArray(body.contextFileIds)
        ? body.contextFileIds
        : [],
      contentLoader: (item) => driveService.readFileContentForAi(item),
      mediaLoader: (item) => driveService.readMediaForAi(item),
    });

    // Persist turn to Supabase per logged-in user
    if (historyKey && supabaseStore.isConfigured()) {
      await supabaseStore.appendAiHistory(historyKey, result);
    }

    return NextResponse.json(result);
  } catch (err) {
    if (err instanceof AiNotConfiguredError) {
      return NextResponse.json(
        { code: "AI_NOT_CONFIGURED", error: err.message },
        { status: 400 }
      );
    }
    console.error("POST /api/drive/ai-search error:", err);
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? err.message
            : "AI Search gặp lỗi khi gọi mô hình AI.",
      },
      { status: 500 }
    );
  }
}
