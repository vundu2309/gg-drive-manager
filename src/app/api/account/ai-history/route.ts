import { connection, NextResponse } from "next/server";
import { getSessionUser, getUserHistoryKey } from "@/lib/auth";
import { supabaseStore } from "@/lib/supabase-store";

export async function GET() {
  await connection();
  const user = await getSessionUser();

  if (!user || !supabaseStore.isConfigured()) {
    return NextResponse.json({ persisted: false, turns: [] });
  }

  const historyKey = getUserHistoryKey(user);
  const turns = await supabaseStore.getAiHistory(historyKey, 30);
  return NextResponse.json({ persisted: true, turns });
}

export async function DELETE() {
  const user = await getSessionUser();

  if (!user || !supabaseStore.isConfigured()) {
    return NextResponse.json({ persisted: false, ok: true });
  }

  const historyKey = getUserHistoryKey(user);
  const ok = await supabaseStore.clearAiHistory(historyKey);
  return NextResponse.json({ persisted: true, ok });
}
