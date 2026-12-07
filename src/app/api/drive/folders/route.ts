import { connection, NextResponse } from "next/server";
import { driveService } from "@/lib/drive-service";

export async function GET() {
  await connection();
  try {
    const folders = await driveService.listAllFolders();
    return NextResponse.json({ folders });
  } catch (err) {
    console.error("GET /api/drive/folders error:", err);
    return NextResponse.json(
      { error: "Không thể tải danh sách thư mục." },
      { status: 500 }
    );
  }
}
