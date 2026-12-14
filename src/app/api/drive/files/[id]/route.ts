import { NextRequest, NextResponse } from "next/server";
import { getUserHistoryKey, requireUser } from "@/lib/auth";
import { driveService } from "@/lib/drive-service";
import { supabaseStore } from "@/lib/supabase-store";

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
    const body = (await request.json()) as {
      name?: string;
      starred?: boolean;
      trashed?: boolean;
      targetFolderId?: string;
    };

    const updated = await driveService.updateFile(id, body);
    if (!updated) {
      return NextResponse.json(
        { error: "Không tìm thấy tệp hoặc thư mục." },
        { status: 404 }
      );
    }

    // Keep pgvector embeddings & chunks in sync when a file is renamed or trashed/restored
    if (
      supabaseStore.isConfigured() &&
      (typeof body.name === "string" || typeof body.trashed === "boolean")
    ) {
      const userKey = getUserHistoryKey(auth.user);
      await supabaseStore
        .syncFileMetadataInIndex(userKey, id, {
          name: updated.name,
          trashed: updated.trashed,
        })
        .catch(() => {});
    }

    return NextResponse.json({ item: updated });
  } catch (err) {
    console.error("PATCH /api/drive/files/[id] error:", err);
    return NextResponse.json(
      { error: "Không thể cập nhật tệp." },
      { status: 500 }
    );
  }
}

export async function DELETE(
  _request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await requireUser();
    if (!auth.ok) {
      return NextResponse.json({ error: auth.error }, { status: auth.status });
    }

    const { id } = await context.params;
    const deleted = await driveService.deletePermanently(id);
    if (!deleted) {
      return NextResponse.json(
        { error: "Không tìm thấy tệp để xóa." },
        { status: 404 }
      );
    }

    // Remove permanently deleted file from pgvector embeddings & chunks
    if (supabaseStore.isConfigured()) {
      const userKey = getUserHistoryKey(auth.user);
      await supabaseStore.deleteFileFromIndex(userKey, id).catch(() => {});
    }

    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error("DELETE /api/drive/files/[id] error:", err);
    return NextResponse.json(
      { error: "Không thể xóa vĩnh viễn tệp." },
      { status: 500 }
    );
  }
}
