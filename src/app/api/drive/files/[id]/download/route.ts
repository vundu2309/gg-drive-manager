import { NextRequest, NextResponse } from "next/server";
import { driveService } from "@/lib/drive-service";

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    const result = await driveService.downloadFile(id);
    if (!result) {
      return NextResponse.json(
        { error: "Không thể tải xuống tệp này." },
        { status: 404 }
      );
    }

    const inline = request.nextUrl.searchParams.get("inline") === "1";
    const encodedFilename = encodeURIComponent(result.filename);
    return new NextResponse(new Uint8Array(result.buffer), {
      status: 200,
      headers: {
        "Content-Type": result.mimeType,
        "Content-Disposition": `${inline ? "inline" : "attachment"}; filename*=UTF-8''${encodedFilename}`,
        "Content-Length": String(result.buffer.length),
        ...(inline ? { "Cache-Control": "private, max-age=300" } : {}),
      },
    });
  } catch (err) {
    console.error("GET /api/drive/files/[id]/download error:", err);
    return NextResponse.json(
      { error: "Lỗi khi tải xuống tệp." },
      { status: 500 }
    );
  }
}
