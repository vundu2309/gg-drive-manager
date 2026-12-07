import { connection, NextResponse } from "next/server";
import { getSessionInfo } from "@/lib/auth";

export async function GET() {
  await connection();
  const session = await getSessionInfo();
  return NextResponse.json(session);
}
