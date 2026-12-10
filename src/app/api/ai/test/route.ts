// Access policy: requires an authenticated, active admin user (401 unauthenticated, 403 disabled or non-admin).
import { NextRequest, NextResponse } from "next/server";
import { getResolvedAiConfig } from "@/lib/ai-config";
import { getMasterDriveOwnerEmail, requireUser } from "@/lib/auth";
import type { AiProviderId } from "@/types/drive";

export async function POST(request: NextRequest) {
  try {
    const auth = await requireUser();
    if (!auth.ok) {
      return NextResponse.json(
        { ok: false, error: auth.error },
        { status: auth.status }
      );
    }
    if (auth.user.role !== "admin") {
      return NextResponse.json(
        { ok: false, error: "Chỉ quản trị viên mới có quyền kiểm tra Cài đặt AI." },
        { status: 403 }
      );
    }

    const body = (await request.json()) as {
      provider?: AiProviderId | "voyage";
      geminiApiKey?: string;
      geminiModel?: string;
      openAiApiKey?: string;
      openAiBaseUrl?: string;
      openAiModel?: string;
      voyageApiKey?: string;
      voyageEmbedModel?: string;
      ollamaBaseUrl?: string;
      ollamaModel?: string;
    };

    const ownerEmail = await getMasterDriveOwnerEmail();
    const saved = await getResolvedAiConfig(ownerEmail || undefined);
    const provider = body.provider || saved.provider;
    const started = Date.now();

    if (provider === "voyage") {
      const apiKey = (body.voyageApiKey || saved.voyageApiKey).trim();
      const model = (body.voyageEmbedModel || saved.voyageEmbedModel).trim();
      if (!apiKey) {
        return NextResponse.json(
          { ok: false, error: "Chưa nhập Voyage AI API Key." },
          { status: 400 }
        );
      }

      const isMultimodal = /multimodal/i.test(model);
      const endpoint = isMultimodal
        ? "https://api.voyageai.com/v1/multimodalembeddings"
        : "https://api.voyageai.com/v1/embeddings";
      const payload = isMultimodal
        ? {
            model,
            input_type: "query",
            output_dimension: 1024,
            inputs: [
              {
                content: [
                  { type: "text", text: "DriveFlow Voyage Multimodal test" },
                ],
              },
            ],
          }
        : {
            model,
            input: ["DriveFlow Voyage AI connectivity test"],
            input_type: "query",
            output_dimension: 1024,
          };

      const res = await fetch(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify(payload),
      });

      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        return NextResponse.json(
          {
            ok: false,
            error:
              errData?.detail ||
              errData?.error?.message ||
              `Voyage AI lỗi (${res.status}). Kiểm tra lại Voyage API Key hoặc tên model.`,
          },
          { status: 400 }
        );
      }

      return NextResponse.json({
        ok: true,
        provider: "voyage",
        model,
        latencyMs: Date.now() - started,
        message: `Kết nối Voyage AI (${model}, 1024-dim) thành công!`,
      });
    }

    if (provider === "gemini") {
      const apiKey = (body.geminiApiKey || saved.geminiApiKey).trim();
      const model = (body.geminiModel || saved.geminiModel).trim();
      if (!apiKey) {
        return NextResponse.json(
          { ok: false, error: "Chưa nhập Gemini API Key." },
          { status: 400 }
        );
      }

      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            contents: [{ parts: [{ text: "Reply with OK" }] }],
            generationConfig: { maxOutputTokens: 8 },
          }),
        }
      );

      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        return NextResponse.json(
          {
            ok: false,
            error:
              errData?.error?.message ||
              `Gemini API lỗi (${res.status}). Kiểm tra lại API key hoặc tên model.`,
          },
          { status: 400 }
        );
      }

      return NextResponse.json({
        ok: true,
        provider: "gemini",
        model,
        latencyMs: Date.now() - started,
        message: `Kết nối Gemini (${model}) thành công!`,
      });
    }

    if (provider === "openai") {
      const apiKey = (body.openAiApiKey || saved.openAiApiKey).trim();
      const baseUrl = (
        body.openAiBaseUrl ||
        saved.openAiBaseUrl ||
        "https://api.openai.com/v1"
      )
        .trim()
        .replace(/\/$/, "");
      const model = (body.openAiModel || saved.openAiModel).trim();
      if (!apiKey) {
        return NextResponse.json(
          { ok: false, error: "Chưa nhập API Key." },
          { status: 400 }
        );
      }

      const res = await fetch(`${baseUrl}/chat/completions`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model,
          max_tokens: 8,
          messages: [{ role: "user", content: "Reply with OK" }],
        }),
      });

      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        return NextResponse.json(
          {
            ok: false,
            error:
              errData?.error?.message ||
              `OpenAI API lỗi (${res.status}). Kiểm tra lại API key.`,
          },
          { status: 400 }
        );
      }

      return NextResponse.json({
        ok: true,
        provider: "openai",
        model,
        latencyMs: Date.now() - started,
        message: `Kết nối OpenAI (${model}) thành công!`,
      });
    }

    if (provider === "ollama") {
      const baseUrl = (body.ollamaBaseUrl || saved.ollamaBaseUrl)
        .trim()
        .replace(/\/$/, "");
      try {
        const res = await fetch(`${baseUrl}/api/tags`, {
          signal: AbortSignal.timeout(5000),
        });
        if (!res.ok) {
          return NextResponse.json(
            {
              ok: false,
              error: `Ollama trả về mã lỗi ${res.status} tại ${baseUrl}`,
            },
            { status: 400 }
          );
        }
        const data = (await res.json()) as {
          models?: Array<{ name: string; size?: number }>;
        };
        const models = (data.models || []).map((m) => m.name);

        return NextResponse.json({
          ok: true,
          provider: "ollama",
          models,
          latencyMs: Date.now() - started,
          message:
            models.length > 0
              ? `Kết nối Ollama thành công! Tìm thấy ${models.length} model trên máy.`
              : "Kết nối Ollama thành công nhưng chưa có model nào (chạy `ollama pull qwen2.5:7b`).",
        });
      } catch {
        return NextResponse.json(
          {
            ok: false,
            error: `Không kết nối được Ollama tại ${baseUrl}. Hãy đảm bảo Ollama đang chạy (ollama serve).`,
          },
          { status: 400 }
        );
      }
    }

    return NextResponse.json(
      { ok: false, error: "Chưa chọn AI provider." },
      { status: 400 }
    );
  } catch (err) {
    console.error("POST /api/ai/test error:", err);
    return NextResponse.json(
      { ok: false, error: "Lỗi khi kiểm tra kết nối AI." },
      { status: 500 }
    );
  }
}
