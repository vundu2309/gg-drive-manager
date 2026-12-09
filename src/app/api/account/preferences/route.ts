import { connection, NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth";
import { supabaseStore } from "@/lib/supabase-store";

export async function GET() {
  await connection();
  const user = await getSessionUser();

  if (!user || !supabaseStore.isConfigured()) {
    return NextResponse.json({
      persisted: false,
      safeMode: null,
      layoutMode: null,
    });
  }

  if (user.id) {
    const dbUser = await supabaseStore.getUserById(user.id);
    if (dbUser) {
      return NextResponse.json({
        persisted: true,
        safeMode: dbUser.safeMode,
        layoutMode: dbUser.layoutMode,
      });
    }
  }

  const settings = user.email
    ? await supabaseStore.getAccountSettings(user.email)
    : null;
  return NextResponse.json({
    persisted: true,
    safeMode: settings?.safeMode ?? false,
    layoutMode: settings?.layoutMode ?? "grid",
  });
}

export async function PATCH(request: NextRequest) {
  try {
    const user = await getSessionUser();
    const body = (await request.json()) as {
      safeMode?: boolean;
      layoutMode?: "grid" | "list";
    };

    if (!user || !supabaseStore.isConfigured()) {
      return NextResponse.json({ persisted: false });
    }

    const patch = {
      ...(typeof body.safeMode === "boolean" ? { safeMode: body.safeMode } : {}),
      ...(body.layoutMode === "grid" || body.layoutMode === "list"
        ? { layoutMode: body.layoutMode }
        : {}),
    };

    const ok = user.id
      ? await supabaseStore.updateUserPreferences(user.id, patch)
      : user.email
        ? await supabaseStore.upsertAccountSettings(user.email, patch)
        : false;

    return NextResponse.json({ persisted: ok });
  } catch (err) {
    console.error("PATCH /api/account/preferences error:", err);
    return NextResponse.json(
      { error: "Không thể lưu cài đặt tài khoản." },
      { status: 500 }
    );
  }
}
