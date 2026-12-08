import { connection, NextResponse } from "next/server";
import { getStoredGoogleSession } from "@/lib/auth";
import { supabaseStore } from "@/lib/supabase-store";

export async function GET() {
  await connection();
  const session = await getStoredGoogleSession();
  const email = session?.user?.email;

  if (!email || !supabaseStore.isConfigured()) {
    return NextResponse.json({ persisted: false, turns: [] });
  }

  const turns = await supabaseStore.getAiHistory(email, 30);
  return NextResponse.json({ persisted: true, turns });
}

export async function DELETE() {
  const session = await getStoredGoogleSession();
  const email = session?.user?.email;

  if (!email || !supabaseStore.isConfigured()) {
    return NextResponse.json({ persisted: false, ok: true });
  }

  const ok = await supabaseStore.clearAiHistory(email);
  return NextResponse.json({ persisted: true, ok });
}
