import { connection, NextRequest, NextResponse } from "next/server";
import { getPublicAiConfig, saveAiConfigCookie } from "@/lib/ai-config";
import type { AiProviderId } from "@/types/drive";

export async function GET() {
  await connection();
  const config = await getPublicAiConfig();
  return NextResponse.json(config);
}

export async function POST(request: NextRequest) {
  try {
    const body = (await request.json()) as {
      provider?: AiProviderId;
      geminiApiKey?: string;
      geminiModel?: string;
      openAiApiKey?: string;
      openAiModel?: string;
      ollamaBaseUrl?: string;
      ollamaModel?: string;
      ollamaEmbedModel?: string;
    };

    await saveAiConfigCookie({
      provider: body.provider,
      ...(body.geminiApiKey ? { geminiApiKey: body.geminiApiKey.trim() } : {}),
      ...(body.geminiModel ? { geminiModel: body.geminiModel.trim() } : {}),
      ...(body.openAiApiKey ? { openAiApiKey: body.openAiApiKey.trim() } : {}),
      ...(body.openAiModel ? { openAiModel: body.openAiModel.trim() } : {}),
      ...(body.ollamaBaseUrl
        ? { ollamaBaseUrl: body.ollamaBaseUrl.trim().replace(/\/$/, "") }
        : {}),
      ...(body.ollamaModel ? { ollamaModel: body.ollamaModel.trim() } : {}),
      ...(body.ollamaEmbedModel !== undefined
        ? { ollamaEmbedModel: body.ollamaEmbedModel.trim() }
        : {}),
    });

    const updated = await getPublicAiConfig();
    return NextResponse.json(updated);
  } catch (err) {
    console.error("POST /api/ai/config error:", err);
    return NextResponse.json(
      { error: "Không thể lưu cấu hình AI." },
      { status: 500 }
    );
  }
}
