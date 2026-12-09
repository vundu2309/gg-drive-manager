import { NextRequest, NextResponse } from "next/server";
import { appUserToProfile, setUserSession } from "@/lib/auth";
import { verifyPassword } from "@/lib/password";
import { supabaseStore } from "@/lib/supabase-store";

export async function POST(request: NextRequest) {
  try {
    if (!supabaseStore.isConfigured()) {
      return NextResponse.json(
        { error: "Hệ thống chưa cấu hình Supabase cho tài khoản người dùng." },
        { status: 500 }
      );
    }

    const body = (await request.json().catch(() => ({}))) as {
      identifier?: string;
      username?: string;
      password?: string;
    };

    const identifier = (body.identifier || body.username || "").trim().toLowerCase();
    const password = typeof body.password === "string" ? body.password : "";

    if (!identifier || !password) {
      return NextResponse.json(
        { error: "Vui lòng nhập tên đăng nhập (hoặc email) và mật khẩu." },
        { status: 400 }
      );
    }

    const user = await supabaseStore.getUserByUsernameOrEmail(identifier);
    if (!user || !user.passwordHash || !verifyPassword(password, user.passwordHash)) {
      return NextResponse.json(
        { error: "Tên đăng nhập hoặc mật khẩu không đúng." },
        { status: 401 }
      );
    }

    if (!user.isActive) {
      return NextResponse.json(
        { error: "Tài khoản này đã bị quản trị viên khóa." },
        { status: 403 }
      );
    }

    const profile = appUserToProfile(user);
    await setUserSession(profile);

    return NextResponse.json({ user: profile });
  } catch (err) {
    console.error("POST /api/auth/login error:", err);
    return NextResponse.json(
      { error: "Không thể đăng nhập lúc này." },
      { status: 500 }
    );
  }
}
