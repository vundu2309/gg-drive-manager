import { NextResponse } from "next/server";
import { start } from "workflow/api";
import { getStoredGoogleSession } from "@/lib/auth";
import { supabaseStore } from "@/lib/supabase-store";
import { aiSyncWorkflow } from "@/workflows/ai-sync";

const STALE_JOB_MS = 10 * 60 * 1000; // 10 minutes without heartbeat -> treat as stale

export async function GET() {
  try {
    const session = await getStoredGoogleSession();
    const userEmail = session?.user?.email;
    if (!userEmail) {
      return NextResponse.json(
        { error: "Cần đăng nhập Google Drive." },
        { status: 401 }
      );
    }

    if (!supabaseStore.isConfigured()) {
      return NextResponse.json({ job: null });
    }

    const job = await supabaseStore.getAiSyncJob(userEmail);
    if (!job) {
      return NextResponse.json({ job: null });
    }

    // Auto-recover if a previous run was interrupted unexpectedly without updating for 10+ minutes
    if (
      job.status === "running" &&
      Date.now() - new Date(job.updatedAt).getTime() > STALE_JOB_MS
    ) {
      await supabaseStore.upsertAiSyncJob(userEmail, {
        status: "failed",
        stage: "failed",
        message: "Tác vụ đồng bộ nền bị gián đoạn quá lâu. Hãy bấm Đồng bộ AI để chạy tiếp.",
        error: "Stale workflow heartbeat",
      });
      const updated = await supabaseStore.getAiSyncJob(userEmail);
      return NextResponse.json({ job: updated });
    }

    return NextResponse.json({ job });
  } catch (err) {
    console.error("GET /api/ai/sync-job error:", err);
    return NextResponse.json(
      { error: "Không thể đọc trạng thái đồng bộ AI." },
      { status: 500 }
    );
  }
}

export async function POST() {
  try {
    const session = await getStoredGoogleSession();
    const userEmail = session?.user?.email;
    if (!userEmail || !session.accessToken) {
      return NextResponse.json(
        { error: "Cần đăng nhập Google Drive để đồng bộ AI trên server." },
        { status: 401 }
      );
    }

    if (!supabaseStore.isConfigured()) {
      return NextResponse.json(
        { error: "Chưa cấu hình Supabase để chạy đồng bộ nền." },
        { status: 400 }
      );
    }

    // Persist encrypted Google tokens so the durable server workflow can access & refresh Drive without browser cookies
    await supabaseStore.saveGoogleTokens(userEmail, {
      accessToken: session.accessToken,
      refreshToken: session.refreshToken,
      expiryDate: session.expiryDate,
    });

    // Avoid starting duplicate concurrent runs if one is actively running
    const existing = await supabaseStore.getAiSyncJob(userEmail);
    if (
      existing?.status === "running" &&
      Date.now() - new Date(existing.updatedAt).getTime() <= STALE_JOB_MS
    ) {
      return NextResponse.json({ job: existing, alreadyRunning: true });
    }

    const nowIso = new Date().toISOString();
    await supabaseStore.upsertAiSyncJob(userEmail, {
      runId: null,
      status: "running",
      stage: "metadata",
      percent: 2,
      message: "Đang khởi động đồng bộ nền trên server (bạn có thể đóng tab)...",
      error: null,
      startedAt: nowIso,
    });

    const run = await start(aiSyncWorkflow, [userEmail]);
    await supabaseStore.upsertAiSyncJob(userEmail, {
      runId: run.runId,
    });

    const job = await supabaseStore.getAiSyncJob(userEmail);
    return NextResponse.json({ job, runId: run.runId });
  } catch (err) {
    console.error("POST /api/ai/sync-job error:", err);
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? err.message
            : "Không thể khởi động đồng bộ nền trên server.",
      },
      { status: 500 }
    );
  }
}

export async function DELETE() {
  try {
    const session = await getStoredGoogleSession();
    const userEmail = session?.user?.email;
    if (!userEmail) {
      return NextResponse.json(
        { error: "Cần đăng nhập Google Drive." },
        { status: 401 }
      );
    }

    if (supabaseStore.isConfigured()) {
      await supabaseStore.upsertAiSyncJob(userEmail, {
        status: "cancelled",
        stage: "cancelled",
        message: "Đang dừng đồng bộ nền trên server...",
      });
    }

    const job = await supabaseStore.getAiSyncJob(userEmail);
    return NextResponse.json({ job });
  } catch (err) {
    console.error("DELETE /api/ai/sync-job error:", err);
    return NextResponse.json(
      { error: "Không thể dừng tác vụ đồng bộ." },
      { status: 500 }
    );
  }
}
