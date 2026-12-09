import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/auth";
import { driveService } from "@/lib/drive-service";

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const admin = await requireAdmin();
    if (!admin) {
      return NextResponse.json(
        { error: "Chỉ quản trị viên mới có quyền chỉnh sửa tệp." },
        { status: 403 }
      );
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
    const admin = await requireAdmin();
    if (!admin) {
      return NextResponse.json(
        { error: "Chỉ quản trị viên mới có quyền xóa tệp." },
        { status: 403 }
      );
    }

    const { id } = await context.params;
    const deleted = await driveService.deletePermanently(id);
    if (!deleted) {
      return NextResponse.json(
        { error: "Không tìm thấy tệp để xóa." },
        { status: 404 }
      );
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
