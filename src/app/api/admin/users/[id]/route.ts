import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/auth";
import { supabaseStore } from "@/lib/supabase-store";
import type { UserRole } from "@/types/drive";

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const admin = await requireAdmin();
    if (!admin) {
      return NextResponse.json(
        { error: "Chỉ quản trị viên mới có quyền cập nhật tài khoản." },
        { status: 403 }
      );
    }

    const { id } = await context.params;
    const body = (await request.json()) as {
      role?: UserRole;
      isActive?: boolean;
    };

    if (admin.id && admin.id === id) {
      if (body.isActive === false || body.role === "member") {
        return NextResponse.json(
          { error: "Không thể tự khóa hoặc hạ quyền tài khoản Admin của chính mình." },
          { status: 400 }
        );
      }
    }

    const updated = await supabaseStore.adminUpdateUser(id, {
      ...(body.role === "admin" || body.role === "member" ? { role: body.role } : {}),
      ...(typeof body.isActive === "boolean" ? { isActive: body.isActive } : {}),
    });

    if (!updated) {
      return NextResponse.json(
        { error: "Không tìm thấy người dùng." },
        { status: 404 }
      );
    }

    return NextResponse.json({
      user: {
        id: updated.id,
        username: updated.username,
        email: updated.email,
        displayName: updated.displayName,
        role: updated.role,
        isActive: updated.isActive,
      },
    });
  } catch (err) {
    console.error("PATCH /api/admin/users/[id] error:", err);
    return NextResponse.json(
      { error: "Không thể cập nhật tài khoản người dùng." },
      { status: 500 }
    );
  }
}
