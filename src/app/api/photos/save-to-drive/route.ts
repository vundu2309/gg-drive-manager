import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/auth";
import { driveService } from "@/lib/drive-service";
import {
  isAllowedGooglePhotosUrl,
  photosService,
} from "@/lib/photos-service";

export async function POST(request: NextRequest) {
  try {
    const admin = await requireAdmin();
    if (!admin) {
      return NextResponse.json(
        { error: "Chỉ quản trị viên mới có quyền lưu ảnh vào Master Drive." },
        { status: 403 }
      );
    }

    const body = (await request.json()) as {
      baseUrl?: string;
      filename?: string;
      mimeType?: string;
      type?: "PHOTO" | "VIDEO";
      parentId?: string;
    };

    if (!body.baseUrl || !isAllowedGooglePhotosUrl(body.baseUrl)) {
      return NextResponse.json(
        { error: "Thiếu hoặc sai đường dẫn ảnh Google Photos." },
        { status: 400 }
      );
    }

    const variant = body.type === "VIDEO" ? "video" : "full";
    const { buffer, contentType } = await photosService.fetchMediaBytes(
      body.baseUrl,
      variant
    );

    const saved = await driveService.uploadBuffer({
      buffer,
      name: body.filename || `google-photo-${Date.now()}.jpg`,
      mimeType: body.mimeType || contentType,
      parentId: body.parentId || "root",
    });

    return NextResponse.json({ item: saved }, { status: 201 });
  } catch (err) {
    console.error("POST /api/photos/save-to-drive error:", err);
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? err.message
            : "Không thể lưu ảnh sang Google Drive.",
      },
      { status: 500 }
    );
  }
}
