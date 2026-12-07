import { connection, NextRequest, NextResponse } from "next/server";
import {
  isAllowedGooglePhotosUrl,
  photosService,
} from "@/lib/photos-service";

export async function GET(request: NextRequest) {
  await connection();
  try {
    const rawUrl = request.nextUrl.searchParams.get("url") || "";
    const variantParam = request.nextUrl.searchParams.get("variant") || "thumb";
    const variant =
      variantParam === "full"
        ? "full"
        : variantParam === "video"
          ? "video"
          : "thumb";

    if (!rawUrl || !isAllowedGooglePhotosUrl(rawUrl)) {
      return NextResponse.json(
        { error: "URL ảnh không hợp lệ." },
        { status: 400 }
      );
    }

    const { buffer, contentType } = await photosService.fetchMediaBytes(
      rawUrl,
      variant
    );

    return new NextResponse(new Uint8Array(buffer), {
      status: 200,
      headers: {
        "Content-Type": contentType,
        "Cache-Control": "private, max-age=1800",
      },
    });
  } catch (err) {
    console.error("GET /api/photos/proxy error:", err);
    return NextResponse.json(
      { error: "Không thể tải ảnh từ Google Photos." },
      { status: 502 }
    );
  }
}
