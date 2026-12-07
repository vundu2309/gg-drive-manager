import { NextResponse } from "next/server";
import { clearGoogleSession } from "@/lib/auth";

export async function POST() {
  await clearGoogleSession();
  return NextResponse.json({ ok: true });
}
