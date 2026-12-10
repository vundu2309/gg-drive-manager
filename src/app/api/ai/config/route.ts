// Access policy: GET requires an authenticated, active workspace user (401/403);
// POST requires an authenticated, active admin user (401 unauthenticated, 403 disabled or non-admin).
import { connection, NextRequest, NextResponse } from "next/server";
import { getPublicAiConfig, saveAiConfigCookie } from "@/lib/ai-config";
import { getMasterDriveOwnerEmail, requireUser } from "@/lib/auth";
import type { AiProviderId } from "@/types/drive";

export async function GET() {
  await connection();
  const auth = await requireUser();
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }
  const ownerEmail = await getMasterDriveOwnerEmail();
  const config = await getPublicAiConfig(ownerEmail || undefined);
  return NextResponse.json(config);
}

export async function POST(request: NextRequest) {
  try {
    const auth = await requireUser();
    if (!auth.ok) {
      return NextResponse.json({ error: auth.error }, { status: auth.status });
    }
    if (auth.user.role !== "admin") {
      return NextResponse.json(
        { error: "Chỉ quản trị viên mới có quyền thay đổi Cài đặt AI." },
        { status: 403 }
      );
    }
    const admin = auth.user;

    const ownerEmail = (await getMasterDriveOwnerEmail()) || admin.email;
    const userEmail = ownerEmail;
    const body = (await request.json()) as {
      provider?: AiProviderId;
      geminiApiKey?: string;
      geminiModel?: string;
      openAiApiKey?: string;
      openAiBaseUrl?: string;
      openAiModel?: string;
      voyageApiKey?: string;
      voyageEmbedModel?: string;
      voyageRerankModel?: string;
      useVoyageRerank?: boolean;
      ollamaBaseUrl?: string;
      ollamaModel?: string;
      ollamaEmbedModel?: string;
    };

    await saveAiConfigCookie(
      {
        provider: body.provider,
        ...(body.geminiApiKey ? { geminiApiKey: body.geminiApiKey.trim() } : {}),
        ...(body.geminiModel ? { geminiModel: body.geminiModel.trim() } : {}),
        ...(body.openAiApiKey ? { openAiApiKey: body.openAiApiKey.trim() } : {}),
        ...(body.openAiBaseUrl
          ? { openAiBaseUrl: body.openAiBaseUrl.trim().replace(/\/$/, "") }
          : {}),
        ...(body.openAiModel ? { openAiModel: body.openAiModel.trim() } : {}),
        ...(body.voyageApiKey !== undefined
          ? { voyageApiKey: body.voyageApiKey.trim() }
          : {}),
        ...(body.voyageEmbedModel
          ? { voyageEmbedModel: body.voyageEmbedModel.trim() }
          : {}),
        ...(body.voyageRerankModel
          ? { voyageRerankModel: body.voyageRerankModel.trim() }
          : {}),
        ...(body.useVoyageRerank !== undefined
          ? { useVoyageRerank: Boolean(body.useVoyageRerank) }
          : {}),
        ...(body.ollamaBaseUrl
          ? { ollamaBaseUrl: body.ollamaBaseUrl.trim().replace(/\/$/, "") }
          : {}),
        ...(body.ollamaModel ? { ollamaModel: body.ollamaModel.trim() } : {}),
        ...(body.ollamaEmbedModel !== undefined
          ? { ollamaEmbedModel: body.ollamaEmbedModel.trim() }
          : {}),
      },
      userEmail
    );

    const updated = await getPublicAiConfig(userEmail);
    return NextResponse.json(updated);
  } catch (err) {
    console.error("POST /api/ai/config error:", err);
    return NextResponse.json(
      { error: "Không thể lưu cấu hình AI." },
      { status: 500 }
    );
  }
}
