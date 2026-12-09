import { connection, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/auth";
import { supabaseStore } from "@/lib/supabase-store";

export async function GET() {
  await connection();
  const admin = await requireAdmin();
  if (!admin) {
    return NextResponse.json(
      { error: "Chỉ quản trị viên mới có quyền xem danh sách người dùng." },
      { status: 403 }
    );
  }

  const users = await supabaseStore.listUsers();
  return NextResponse.json({
    users: users.map((u) => ({
      id: u.id,
      username: u.username,
      email: u.email,
      displayName: u.displayName,
      avatarUrl: u.avatarUrl,
      hasGoogle: Boolean(u.googleSub),
      hasPassword: Boolean(u.passwordHash),
      role: u.role,
      isActive: u.isActive,
      createdAt: u.createdAt,
    })),
  });
}
