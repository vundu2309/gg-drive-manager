import { connection, NextRequest, NextResponse } from "next/server";
import { getStoredGoogleSession } from "@/lib/auth";
import { supabaseStore } from "@/lib/supabase-store";

export async function GET() {
  await connection();
  const session = await getStoredGoogleSession();
  const email = session?.user?.email;

  if (!email || !supabaseStore.isConfigured()) {
    return NextResponse.json({
      persisted: false,
      safeMode: null,
      layoutMode: null,
    });
  }

  const settings = await supabaseStore.getAccountSettings(email);
  return NextResponse.json({
    persisted: true,
    safeMode: settings?.safeMode ?? false,
    layoutMode: settings?.layoutMode ?? "grid",
  });
}

export async function PATCH(request: NextRequest) {
  try {
    const session = await getStoredGoogleSession();
    const email = session?.user?.email;
    const body = (await request.json()) as {
      safeMode?: boolean;
      layoutMode?: "grid" | "list";
    };

    if (!email || !supabaseStore.isConfigured()) {
      return NextResponse.json({ persisted: false });
    }

    const ok = await supabaseStore.upsertAccountSettings(email, {
      ...(typeof body.safeMode === "boolean" ? { safeMode: body.safeMode } : {}),
      ...(body.layoutMode === "grid" || body.layoutMode === "list"
        ? { layoutMode: body.layoutMode }
        : {}),
    });

    return NextResponse.json({ persisted: ok });
  } catch (err) {
    console.error("PATCH /api/account/preferences error:", err);
    return NextResponse.json(
      { error: "Không thể lưu cài đặt tài khoản." },
      { status: 500 }
    );
  }
}
