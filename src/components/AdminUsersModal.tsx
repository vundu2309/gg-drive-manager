"use client";

import { useEffect, useState } from "react";
import {
  CheckCircle2,
  HardDrive,
  Loader2,
  RefreshCw,
  Shield,
  UserCheck,
  UserX,
  Users,
  X,
} from "lucide-react";
import type { UserRole } from "@/types/drive";

interface AdminUserItem {
  id: string;
  username: string | null;
  email: string | null;
  displayName: string;
  avatarUrl: string | null;
  hasGoogle: boolean;
  hasPassword: boolean;
  role: UserRole;
  isActive: boolean;
  createdAt: string;
}

interface AdminUsersModalProps {
  open: boolean;
  onClose: () => void;
  currentUserId?: string;
  masterDriveConnected?: boolean;
  masterDriveEmail?: string;
}

export function AdminUsersModal({
  open,
  onClose,
  currentUserId,
  masterDriveConnected,
  masterDriveEmail,
}: AdminUsersModalProps) {
  const [users, setUsers] = useState<AdminUserItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  async function loadUsers() {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/admin/users");
      const data = (await res.json()) as {
        users?: AdminUserItem[];
        error?: string;
      };
      if (!res.ok) {
        setError(data.error || "Không thể tải danh sách người dùng.");
        return;
      }
      setUsers(data.users || []);
    } catch {
      setError("Lỗi kết nối khi tải danh sách người dùng.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("/api/admin/users");
        const data = (await res.json()) as {
          users?: AdminUserItem[];
          error?: string;
        };
        if (cancelled) return;
        if (!res.ok) {
          setError(data.error || "Không thể tải danh sách người dùng.");
          return;
        }
        setError(null);
        setUsers(data.users || []);
      } catch {
        if (!cancelled) {
          setError("Lỗi kết nối khi tải danh sách người dùng.");
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open]);

  async function handleUpdateUser(
    id: string,
    patch: { role?: UserRole; isActive?: boolean }
  ) {
    setBusyId(id);
    setError(null);
    try {
      const res = await fetch(`/api/admin/users/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setError(data.error || "Không thể cập nhật người dùng.");
        return;
      }
      setUsers((prev) =>
        prev.map((u) =>
          u.id === id
            ? {
                ...u,
                role: patch.role ?? u.role,
                isActive: patch.isActive ?? u.isActive,
              }
            : u
        )
      );
    } catch {
      setError("Lỗi kết nối khi cập nhật người dùng.");
    } finally {
      setBusyId(null);
    }
  }

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-3 backdrop-blur-[2px] sm:p-4"
      onClick={onClose}
    >
      <div
        className="flex max-h-[88vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-[#E7E6E2] bg-white shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-[#E7E6E2] px-5 py-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600">
              <Users className="h-4.5 w-4.5" />
            </div>
            <div>
              <h2 className="text-[15px] font-semibold text-[#18181B]">
                Quản trị hệ thống & Master Drive
              </h2>
              <p className="text-[12px] text-[#71717A]">
                Quản lý kết nối Google Drive chung và tài khoản người dùng
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg text-[#71717A] hover:bg-black/[0.05] hover:text-[#18181B]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 space-y-5 overflow-y-auto p-5">
          {/* Master Google Drive Connection Card */}
          <div className="rounded-xl border border-[#E7E6E2] bg-[#FAF9F7] p-4">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex items-start gap-3">
                <div
                  className={`mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${
                    masterDriveConnected
                      ? "bg-emerald-100 text-emerald-700"
                      : "bg-amber-100 text-amber-700"
                  }`}
                >
                  <HardDrive className="h-4.5 w-4.5" />
                </div>
                <div>
                  <div className="flex items-center gap-2">
                    <span className="text-[13.5px] font-semibold text-[#18181B]">
                      Master Google Drive dùng chung
                    </span>
                    {masterDriveConnected && (
                      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-medium text-emerald-700">
                        <CheckCircle2 className="h-3 w-3" />
                        Đã kết nối
                      </span>
                    )}
                  </div>
                  <p className="mt-0.5 text-[12px] text-[#52525B]">
                    {masterDriveConnected
                      ? `Kho dữ liệu gốc: ${masterDriveEmail || "Tài khoản Admin"}. Toàn bộ user truy cập chung kho này ở chế độ chỉ đọc.`
                      : "Chưa kết nối Google Drive gốc. Bấm nút bên phải để kết nối 1 lần duy nhất."}
                  </p>
                </div>
              </div>
              <a
                href="/api/auth/google?intent=connect-drive"
                className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-xl bg-[#2563EB] px-3.5 py-2 text-[12.5px] font-semibold text-white transition-colors hover:bg-[#1D4ED8]"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                <span>
                  {masterDriveConnected
                    ? "Kết nối lại Master Drive"
                    : "Kết nối Master Drive"}
                </span>
              </a>
            </div>
          </div>

          {/* Error Banner */}
          {error && (
            <div className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-[12.5px] text-rose-700">
              {error}
            </div>
          )}

          {/* User List */}
          <div>
            <div className="mb-2.5 flex items-center justify-between">
              <h3 className="text-[13px] font-semibold text-[#18181B]">
                Danh sách tài khoản ({users.length})
              </h3>
              <button
                type="button"
                onClick={loadUsers}
                disabled={loading}
                className="inline-flex cursor-pointer items-center gap-1 text-[12px] font-medium text-[#52525B] hover:text-[#18181B]"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`}
                />
                Làm mới
              </button>
            </div>

            {loading && users.length === 0 ? (
              <div className="flex items-center justify-center py-10 text-[#71717A]">
                <Loader2 className="h-5 w-5 animate-spin" />
              </div>
            ) : (
              <div className="divide-y divide-[#F0EFEA] overflow-hidden rounded-xl border border-[#E7E6E2]">
                {users.map((u) => {
                  const isSelf = currentUserId === u.id;
                  const isBusy = busyId === u.id;
                  return (
                    <div
                      key={u.id}
                      className="flex flex-col gap-2.5 bg-white px-4 py-3 sm:flex-row sm:items-center sm:justify-between"
                    >
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="truncate text-[13.5px] font-semibold text-[#18181B]">
                            {u.displayName}
                          </span>
                          {isSelf && (
                            <span className="rounded bg-black/[0.06] px-1.5 py-0.5 text-[10.5px] font-medium text-[#52525B]">
                              Bạn
                            </span>
                          )}
                          <span
                            className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] font-semibold ${
                              u.role === "admin"
                                ? "bg-indigo-100 text-indigo-700"
                                : "bg-zinc-100 text-zinc-700"
                            }`}
                          >
                            {u.role === "admin" && (
                              <Shield className="h-2.5 w-2.5" />
                            )}
                            {u.role === "admin" ? "Admin" : "Member"}
                          </span>
                          {!u.isActive && (
                            <span className="rounded-full bg-rose-100 px-2 py-0.5 text-[10.5px] font-semibold text-rose-700">
                              Đã khóa
                            </span>
                          )}
                        </div>
                        <p className="mt-0.5 truncate text-[12px] text-[#71717A]">
                          {[
                            u.username ? `@${u.username}` : null,
                            u.email,
                            u.hasGoogle ? "Google" : null,
                            u.hasPassword ? "Mật khẩu" : null,
                          ]
                            .filter(Boolean)
                            .join(" · ")}
                        </p>
                      </div>

                      {!isSelf && (
                        <div className="flex shrink-0 items-center gap-2">
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() =>
                              handleUpdateUser(u.id, {
                                role: u.role === "admin" ? "member" : "admin",
                              })
                            }
                            className="cursor-pointer rounded-lg border border-[#E7E6E2] px-2.5 py-1.5 text-[12px] font-medium text-[#3F3F46] hover:bg-[#FAF9F7] disabled:opacity-50"
                          >
                            {u.role === "admin"
                              ? "Hạ xuống Member"
                              : "Nâng lên Admin"}
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() =>
                              handleUpdateUser(u.id, { isActive: !u.isActive })
                            }
                            className={`inline-flex cursor-pointer items-center gap-1 rounded-lg px-2.5 py-1.5 text-[12px] font-medium disabled:opacity-50 ${
                              u.isActive
                                ? "border border-rose-200 bg-rose-50 text-rose-700 hover:bg-rose-100"
                                : "border border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100"
                            }`}
                          >
                            {u.isActive ? (
                              <>
                                <UserX className="h-3.5 w-3.5" />
                                Khóa
                              </>
                            ) : (
                              <>
                                <UserCheck className="h-3.5 w-3.5" />
                                Mở khóa
                              </>
                            )}
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
