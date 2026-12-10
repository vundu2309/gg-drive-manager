// Access policy: GET requires an authenticated, active workspace user (401/403);
// POST and DELETE require an authenticated, active admin user (401 unauthenticated, 403 disabled or non-admin).
import { NextResponse } from "next/server";
import { start } from "workflow/api";
import {
  getMasterDriveOwnerEmail,
  requireUser,
} from "@/lib/auth";
import { supabaseStore } from "@/lib/supabase-store";
import { aiSyncWorkflow } from "@/workflows/ai-sync";

const STALE_JOB_MS = 10 * 60 * 1000;

export async function GET() {
  try {
    const auth = await requireUser();
    if (!auth.ok) {
      return NextResponse.json({ error: auth.error }, { status: auth.status });
    }

    if (!supabaseStore.isConfigured()) {
      return NextResponse.json({ job: null });
    }

    const ownerEmail = await getMasterDriveOwnerEmail();
    if (!ownerEmail) {
      return NextResponse.json({ job: null });
    }

    const job = await supabaseStore.getAiSyncJob(ownerEmail);
    if (!job) {
      return NextResponse.json({ job: null });
    }

    if (
      job.status === "running" &&
      Date.now() - new Date(job.updatedAt).getTime() > STALE_JOB_MS
    ) {
      await supabaseStore.upsertAiSyncJob(ownerEmail, {
        status: "failed",
        stage: "failed",
        message:
          "Tác vụ đồng bộ nền bị gián đoạn quá lâu. Hãy bấm Đồng bộ AI để chạy tiếp.",
        error: "Stale workflow heartbeat",
      });
      const updated = await supabaseStore.getAiSyncJob(ownerEmail);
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
    const auth = await requireUser();
    if (!auth.ok) {
      return NextResponse.json({ error: auth.error }, { status: auth.status });
    }
    if (auth.user.role !== "admin") {
      return NextResponse.json(
        { error: "Chỉ quản trị viên mới có quyền chạy Đồng bộ AI." },
        { status: 403 }
      );
    }

    if (!supabaseStore.isConfigured()) {
      return NextResponse.json(
        { error: "Chưa cấu hình Supabase để chạy đồng bộ nền." },
        { status: 400 }
      );
    }

    const ownerEmail = await getMasterDriveOwnerEmail();
    if (!ownerEmail) {
      return NextResponse.json(
        { error: "Chưa kết nối Master Google Drive. Hãy kết nối trước khi đồng bộ." },
        { status: 400 }
      );
    }

    const existing = await supabaseStore.getAiSyncJob(ownerEmail);
    if (
      existing?.status === "running" &&
      Date.now() - new Date(existing.updatedAt).getTime() <= STALE_JOB_MS
    ) {
      return NextResponse.json({ job: existing, alreadyRunning: true });
    }

    const nowIso = new Date().toISOString();
    await supabaseStore.upsertAiSyncJob(ownerEmail, {
      runId: null,
      status: "running",
      stage: "metadata",
      percent: 2,
      message: "Đang khởi động đồng bộ nền trên server (bạn có thể đóng tab)...",
      error: null,
      startedAt: nowIso,
    });

    const run = await start(aiSyncWorkflow, [ownerEmail]);
    await supabaseStore.upsertAiSyncJob(ownerEmail, {
      runId: run.runId,
    });

    const job = await supabaseStore.getAiSyncJob(ownerEmail);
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
    const auth = await requireUser();
    if (!auth.ok) {
      return NextResponse.json({ error: auth.error }, { status: auth.status });
    }
    if (auth.user.role !== "admin") {
      return NextResponse.json(
        { error: "Chỉ quản trị viên mới có quyền dừng Đồng bộ AI." },
        { status: 403 }
      );
    }

    const ownerEmail = await getMasterDriveOwnerEmail();
    if (ownerEmail && supabaseStore.isConfigured()) {
      await supabaseStore.upsertAiSyncJob(ownerEmail, {
        status: "cancelled",
        stage: "cancelled",
        message: "Đang dừng đồng bộ nền trên server...",
      });
    }

    const job = ownerEmail ? await supabaseStore.getAiSyncJob(ownerEmail) : null;
    return NextResponse.json({ job });
  } catch (err) {
    console.error("DELETE /api/ai/sync-job error:", err);
    return NextResponse.json(
      { error: "Không thể dừng tác vụ đồng bộ." },
      { status: 500 }
    );
  }
}
