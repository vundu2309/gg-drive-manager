import { connection, NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/auth";
import { photosService, PhotosScopeError } from "@/lib/photos-service";

export async function POST() {
  try {
    const admin = await requireAdmin();
    if (!admin) {
      return NextResponse.json(
        { error: "Chỉ quản trị viên mới có quyền truy cập Google Photos." },
        { status: 403 }
      );
    }

    const session = await photosService.createSession();
    return NextResponse.json(session, { status: 201 });
  } catch (err) {
    if (err instanceof PhotosScopeError) {
      return NextResponse.json(
        { code: "PHOTOS_SCOPE_MISSING", error: err.message },
        { status: 403 }
      );
    }
    console.error("POST /api/photos/session error:", err);
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? err.message
            : "Không thể khởi tạo Google Photos Picker.",
      },
      { status: 400 }
    );
  }
}

export async function GET(request: NextRequest) {
  await connection();
  try {
    const sessionId = request.nextUrl.searchParams.get("sessionId");
    if (!sessionId) {
      return NextResponse.json(
        { error: "Thiếu sessionId." },
        { status: 400 }
      );
    }

    const session = await photosService.getSession(sessionId);
    if (!session.mediaItemsSet) {
      return NextResponse.json({ session, items: [] });
    }

    const items = await photosService.listPickedItems(sessionId);
    return NextResponse.json({ session, items });
  } catch (err) {
    console.error("GET /api/photos/session error:", err);
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? err.message
            : "Không thể lấy ảnh từ Google Photos Picker.",
      },
      { status: 500 }
    );
  }
}
