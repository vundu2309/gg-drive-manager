// Access policy: GET and POST require an authenticated, active user (401/403).
// Each user can override their own AI config; Admin saves also update the shared system default.
import { connection, NextRequest, NextResponse } from "next/server";
import { getPublicAiConfig, saveAiConfigCookie } from "@/lib/ai-config";
import { getUserHistoryKey, requireUser } from "@/lib/auth";
import type { AiProviderId } from "@/types/drive";

export async function GET() {
  await connection();
  const auth = await requireUser();
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }
  const userKey = getUserHistoryKey(auth.user);
  const config = await getPublicAiConfig(userKey);
  return NextResponse.json(config);
}

export async function POST(request: NextRequest) {
  try {
    const auth = await requireUser();
    if (!auth.ok) {
      return NextResponse.json({ error: auth.error }, { status: auth.status });
    }
    const user = auth.user;
    const userKey = getUserHistoryKey(user);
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
      userKey,
      { saveAsWorkspaceDefault: user.role === "admin" }
    );

    const updated = await getPublicAiConfig(userKey);
    return NextResponse.json(updated);
  } catch (err) {
    console.error("POST /api/ai/config error:", err);
    return NextResponse.json(
      { error: "Không thể lưu cấu hình AI." },
      { status: 500 }
    );
  }
}
