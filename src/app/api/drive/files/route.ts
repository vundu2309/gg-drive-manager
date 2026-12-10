import { after, NextRequest, NextResponse } from "next/server";
import { getMasterDriveOwnerEmail, requireAdmin } from "@/lib/auth";
import { getResolvedAiConfig } from "@/lib/ai-config";
import { syncUploadedFilesToIndex } from "@/lib/ai-search";
import { driveService } from "@/lib/drive-service";
import { supabaseStore } from "@/lib/supabase-store";
import type { DriveItem, DriveView, SortDirection, SortField } from "@/types/drive";

export async function GET(request: NextRequest) {
  try {
    const sp = request.nextUrl.searchParams;
    const folderId = sp.get("folderId") || "root";
    const view = (sp.get("view") || "my-drive") as DriveView;
    const query = sp.get("q") || "";
    const sortBy = (sp.get("sortBy") || "modifiedTime") as SortField;
    const sortDir = (sp.get("sortDir") || "desc") as SortDirection;

    const data = await driveService.listFiles({
      folderId,
      view,
      query,
      sortBy,
      sortDir,
    });
    return NextResponse.json(data);
  } catch (err) {
    console.error("GET /api/drive/files error:", err);
    return NextResponse.json(
      { error: "Không thể tải danh sách tệp từ Drive." },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  try {
    const admin = await requireAdmin();
    if (!admin) {
      return NextResponse.json(
        { error: "Chỉ quản trị viên mới có quyền tải tệp hoặc tạo thư mục." },
        { status: 403 }
      );
    }

    const contentType = request.headers.get("content-type") || "";

    if (contentType.includes("multipart/form-data")) {
      const formData = await request.formData();
      const parentId = (formData.get("parentId") as string) || "root";
      const files = formData
        .getAll("files")
        .filter((f): f is File => f instanceof File);

      if (files.length === 0) {
        const single = formData.get("file");
        if (single instanceof File) files.push(single);
      }

      if (files.length === 0) {
        return NextResponse.json(
          { error: "Chưa chọn tệp nào để tải lên." },
          { status: 400 }
        );
      }

      const uploaded: DriveItem[] = [];
      for (const file of files) {
        const item = await driveService.uploadFile(file, parentId);
        uploaded.push(item);
      }

      // Auto-sync newly uploaded file(s) into Supabase pgvector (metadata + chunks + media caption)
      let autoSyncScheduled = false;
      if (uploaded.length > 0 && supabaseStore.isConfigured()) {
        const ownerEmail = await getMasterDriveOwnerEmail();
        if (ownerEmail) {
          autoSyncScheduled = true;
          const runAutoSync = async () => {
            try {
              const cfg = await getResolvedAiConfig(ownerEmail);
              const useVoyageMultimodal = Boolean(
                cfg.voyageApiKey && /multimodal/i.test(cfg.voyageEmbedModel || "")
              );
              const preferVideoThumbnail =
                useVoyageMultimodal ||
                cfg.provider === "ollama" ||
                cfg.provider === "openai";
              await syncUploadedFilesToIndex(ownerEmail, uploaded, {
                contentLoader: (item) =>
                  driveService.readFileContentForAi(item, {
                    userEmail: ownerEmail,
                    maxChars: 40_000,
                  }),
                mediaLoader: (item) =>
                  driveService.readMediaForAi(item, {
                    preferVideoThumbnail,
                    userEmail: ownerEmail,
                  }),
              });
            } catch (syncErr) {
              console.warn("[POST /api/drive/files] auto-sync failed:", syncErr);
            }
          };
          try {
            after(runAutoSync);
          } catch {
            // Outside Next.js request scope (e.g. Vitest unit tests)
            void runAutoSync();
          }
        }
      }

      return NextResponse.json(
        { items: uploaded, autoSyncScheduled },
        { status: 201 }
      );
    }

    const body = await request.json();
    const { name, parentId = "root" } = body as {
      name?: string;
      parentId?: string;
    };

    if (!name || !name.trim()) {
      return NextResponse.json(
        { error: "Tên thư mục không được để trống." },
        { status: 400 }
      );
    }

    const folder = await driveService.createFolder(name, parentId);
    return NextResponse.json({ item: folder }, { status: 201 });
  } catch (err) {
    console.error("POST /api/drive/files error:", err);
    return NextResponse.json(
      { error: "Không thể tạo thư mục hoặc tải tệp lên." },
      { status: 500 }
    );
  }
}
