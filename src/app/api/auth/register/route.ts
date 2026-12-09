import { NextRequest, NextResponse } from "next/server";
import { appUserToProfile, setUserSession } from "@/lib/auth";
import {
  hashPassword,
  validatePassword,
  validateUsername,
} from "@/lib/password";
import { supabaseStore } from "@/lib/supabase-store";

export async function POST(request: NextRequest) {
  try {
    if (!supabaseStore.isConfigured()) {
      return NextResponse.json(
        { error: "Hệ thống chưa cấu hình Supabase để đăng ký tài khoản." },
        { status: 500 }
      );
    }

    const body = (await request.json().catch(() => ({}))) as {
      username?: string;
      password?: string;
      displayName?: string;
      email?: string;
    };

    const username = (body.username || "").trim().toLowerCase();
    const password = typeof body.password === "string" ? body.password : "";
    const displayName = (body.displayName || "").trim() || username;
    const email = (body.email || "").trim().toLowerCase() || null;

    const usernameErr = validateUsername(username);
    if (usernameErr) {
      return NextResponse.json({ error: usernameErr }, { status: 400 });
    }

    const passwordErr = validatePassword(password);
    if (passwordErr) {
      return NextResponse.json({ error: passwordErr }, { status: 400 });
    }

    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return NextResponse.json(
        { error: "Địa chỉ email không hợp lệ." },
        { status: 400 }
      );
    }

    const passwordHash = hashPassword(password);
    const created = await supabaseStore.createPasswordUser({
      username,
      passwordHash,
      displayName,
      email,
      role: "member",
    });

    if (!created.user) {
      return NextResponse.json(
        { error: created.error || "Không thể tạo tài khoản." },
        { status: 409 }
      );
    }

    const profile = appUserToProfile(created.user);
    await setUserSession(profile);

    return NextResponse.json({ user: profile }, { status: 201 });
  } catch (err) {
    console.error("POST /api/auth/register error:", err);
    return NextResponse.json(
      { error: "Không thể đăng ký tài khoản lúc này." },
      { status: 500 }
    );
  }
}
