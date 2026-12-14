// Access policy: GET, PATCH, POST require an authenticated, active user (401/403).
// Operates strictly on the authenticated user's own Drive file and pgvector row.
import { NextRequest, NextResponse } from "next/server";
import {
  inspectSingleFileForAgent,
  updateFileDescriptionForAgent,
} from "@/lib/ai-search";
import { getUserHistoryKey, requireUser } from "@/lib/auth";
import { driveService } from "@/lib/drive-service";
import { supabaseStore } from "@/lib/supabase-store";

export async function GET(
  _request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await requireUser();
    if (!auth.ok) {
      return NextResponse.json({ error: auth.error }, { status: auth.status });
    }
    if (!supabaseStore.isConfigured()) {
      return NextResponse.json({ description: null, configured: false });
    }
    const { id } = await context.params;
    const userKey = getUserHistoryKey(auth.user);
    const description = await supabaseStore.getFileExcerpt(userKey, id);
    return NextResponse.json({ description, configured: true });
  } catch (err) {
    console.error("GET /api/drive/files/[id]/ai-description error:", err);
    return NextResponse.json(
      { error: "Không thể tải mô tả AI của tệp." },
      { status: 500 }
    );
  }
}

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await requireUser();
    if (!auth.ok) {
      return NextResponse.json({ error: auth.error }, { status: auth.status });
    }
    const { id } = await context.params;
    const body = (await request.json()) as { description?: string };
    const description = (body.description || "").trim();
    if (!description) {
      return NextResponse.json(
        { error: "Mô tả không được để trống." },
        { status: 400 }
      );
    }

    const userKey = getUserHistoryKey(auth.user);
    const files = await driveService.getSearchableFiles(true);
    const target = files.find((f) => f.id === id);
    if (!target) {
      return NextResponse.json(
        { error: "Không tìm thấy tệp trên Drive." },
        { status: 404 }
      );
    }

    const res = await updateFileDescriptionForAgent({
      file: target,
      userEmail: userKey,
      description,
    });
    if (!res.ok) {
      return NextResponse.json(
        { error: res.error || "Không thể cập nhật mô tả AI." },
        { status: 400 }
      );
    }
    return NextResponse.json({ ok: true, description });
  } catch (err) {
    console.error("PATCH /api/drive/files/[id]/ai-description error:", err);
    return NextResponse.json(
      { error: "Không thể cập nhật mô tả AI." },
      { status: 500 }
    );
  }
}

export async function POST(
  _request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await requireUser();
    if (!auth.ok) {
      return NextResponse.json({ error: auth.error }, { status: auth.status });
    }
    const { id } = await context.params;
    const userKey = getUserHistoryKey(auth.user);
    const files = await driveService.getSearchableFiles(true);
    const target = files.find((f) => f.id === id);
    if (!target) {
      return NextResponse.json(
        { error: "Không tìm thấy tệp trên Drive." },
        { status: 404 }
      );
    }

    const inspected = await inspectSingleFileForAgent({
      file: target,
      userEmail: userKey,
      detailed: true,
      question: "quét lại tệp này từ đầu",
      contentLoader: (item) => driveService.readFileContentForAi(item),
      mediaLoader: (item) =>
        driveService.readMediaForAi(item, { preferVideoThumbnail: true }),
    });

    return NextResponse.json({
      ok: true,
      description: inspected.content,
      source: inspected.source,
    });
  } catch (err) {
    console.error("POST /api/drive/files/[id]/ai-description error:", err);
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? err.message
            : "Không thể quét lại nội dung tệp bằng AI.",
      },
      { status: 500 }
    );
  }
}
