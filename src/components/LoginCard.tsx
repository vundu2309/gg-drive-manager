"use client";

import { useState, type FormEvent } from "react";
import { useSearchParams } from "next/navigation";
import {
  AlertCircle,
  HardDrive,
  Loader2,
  Lock,
  User,
} from "lucide-react";

const AUTH_ERROR_MESSAGES: Record<string, string> = {
  access_denied:
    "Bạn đã hủy cấp quyền đăng nhập Google. Vui lòng thử lại để vào DriveFlow.",
  oauth_failed:
    "Không thể hoàn tất xác thực với Google. Vui lòng thử đăng nhập lại.",
  missing_code: "Thiếu mã xác thực từ Google OAuth. Vui lòng thử lại.",
  no_access_token:
    "Google không trả về access token hợp lệ. Vui lòng thử đăng nhập lại.",
  session_expired:
    "Phiên đăng nhập của bạn đã hết hạn. Vui lòng đăng nhập lại.",
  account_disabled:
    "Tài khoản này đã bị quản trị viên khóa. Liên hệ quản trị viên để mở lại.",
};

export function LoginCard() {
  const searchParams = useSearchParams();
  const authError = searchParams.get("authError");

  const [tab, setTab] = useState<"login" | "register">("login");
  const [identifier, setIdentifier] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [redirecting, setRedirecting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const errorMessage =
    formError ||
    (authError
      ? AUTH_ERROR_MESSAGES[authError] ||
        `Đăng nhập thất bại (${authError}). Vui lòng thử lại.`
      : null);

  function handleGoogleLogin() {
    setFormError(null);
    setRedirecting(true);
    window.location.assign("/api/auth/google?intent=login");
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setFormError(null);

    const cleanId = identifier.trim();
    if (!cleanId || !password) {
      setFormError("Vui lòng nhập đầy đủ tên đăng nhập và mật khẩu.");
      return;
    }

    if (tab === "register") {
      if (password.length < 6) {
        setFormError("Mật khẩu phải có ít nhất 6 ký tự.");
        return;
      }
      if (password !== confirmPassword) {
        setFormError("Mật khẩu xác nhận không khớp.");
        return;
      }
    }

    setSubmitting(true);
    try {
      const endpoint =
        tab === "login" ? "/api/auth/login" : "/api/auth/register";
      const payload =
        tab === "login"
          ? { identifier: cleanId, password }
          : {
              username: cleanId,
              displayName: displayName.trim() || cleanId,
              password,
            };

      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };

      if (!res.ok) {
        setFormError(data.error || "Không thể xác thực tài khoản.");
        return;
      }

      window.location.assign("/");
    } catch {
      setFormError("Lỗi kết nối máy chủ. Vui lòng thử lại.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="w-full max-w-[420px] rounded-2xl border border-[#E7E6E2] bg-white p-6 shadow-sm sm:p-8">
      {/* Brand Header */}
      <div className="flex flex-col items-center text-center">
        <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[#2563EB] text-white shadow-sm">
          <HardDrive className="h-6 w-6" />
        </div>
        <h1 className="mt-4 text-[22px] font-semibold tracking-tight text-[#18181B]">
          {tab === "login" ? "Đăng nhập DriveFlow" : "Tạo tài khoản DriveFlow"}
        </h1>
        <p className="mt-1.5 text-[13.5px] leading-relaxed text-[#52525B]">
          Truy cập kho Google Drive chung và tìm kiếm ảnh, video, tài liệu thông
          minh bằng AI.
        </p>
      </div>

      {/* Mode Switcher */}
      <div className="mt-5 grid grid-cols-2 rounded-xl bg-[#F4F3EF] p-1">
        <button
          type="button"
          onClick={() => {
            setTab("login");
            setFormError(null);
          }}
          className={`cursor-pointer rounded-lg py-2 text-[13px] font-semibold transition-colors ${
            tab === "login"
              ? "bg-white text-[#18181B] shadow-2xs"
              : "text-[#71717A] hover:text-[#18181B]"
          }`}
        >
          Đăng nhập
        </button>
        <button
          type="button"
          onClick={() => {
            setTab("register");
            setFormError(null);
          }}
          className={`cursor-pointer rounded-lg py-2 text-[13px] font-semibold transition-colors ${
            tab === "register"
              ? "bg-white text-[#18181B] shadow-2xs"
              : "text-[#71717A] hover:text-[#18181B]"
          }`}
        >
          Đăng ký mới
        </button>
      </div>

      {/* Error Alert */}
      {errorMessage && (
        <div
          role="alert"
          className="mt-4 flex items-start gap-2.5 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-[12.5px] leading-relaxed text-rose-700"
        >
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
          <span>{errorMessage}</span>
        </div>
      )}

      {/* Username / Password Form */}
      <form onSubmit={handleSubmit} className="mt-5 space-y-3.5">
        {tab === "register" && (
          <div>
            <label className="mb-1 block text-[12.5px] font-medium text-[#3F3F46]">
              Tên hiển thị
            </label>
            <input
              type="text"
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              placeholder="Ví dụ: Nguyễn Văn A"
              autoComplete="name"
              className="h-11 w-full rounded-xl border border-[#D4D4D8] bg-white px-3.5 text-[14px] text-[#18181B] outline-none transition-colors focus:border-[#2563EB]"
            />
          </div>
        )}

        <div>
          <label className="mb-1 block text-[12.5px] font-medium text-[#3F3F46]">
            {tab === "login" ? "Tên đăng nhập hoặc Email" : "Tên đăng nhập"}
          </label>
          <div className="relative">
            <User className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-[#A1A1AA]" />
            <input
              type="text"
              value={identifier}
              onChange={(e) => setIdentifier(e.target.value)}
              placeholder={
                tab === "login" ? "username hoặc email" : "vd: minh_nguyen"
              }
              autoComplete="username"
              required
              className="h-11 w-full rounded-xl border border-[#D4D4D8] bg-white pr-3.5 pl-10 text-[14px] text-[#18181B] outline-none transition-colors focus:border-[#2563EB]"
            />
          </div>
        </div>

        <div>
          <label className="mb-1 block text-[12.5px] font-medium text-[#3F3F46]">
            Mật khẩu
          </label>
          <div className="relative">
            <Lock className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-[#A1A1AA]" />
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder={tab === "register" ? "Tối thiểu 6 ký tự" : "••••••••"}
              autoComplete={
                tab === "login" ? "current-password" : "new-password"
              }
              required
              className="h-11 w-full rounded-xl border border-[#D4D4D8] bg-white pr-3.5 pl-10 text-[14px] text-[#18181B] outline-none transition-colors focus:border-[#2563EB]"
            />
          </div>
        </div>

        {tab === "register" && (
          <div>
            <label className="mb-1 block text-[12.5px] font-medium text-[#3F3F46]">
              Nhập lại mật khẩu
            </label>
            <div className="relative">
              <Lock className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-[#A1A1AA]" />
              <input
                type="password"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="Nhập lại mật khẩu"
                autoComplete="new-password"
                required
                className="h-11 w-full rounded-xl border border-[#D4D4D8] bg-white pr-3.5 pl-10 text-[14px] text-[#18181B] outline-none transition-colors focus:border-[#2563EB]"
              />
            </div>
          </div>
        )}

        <button
          type="submit"
          disabled={submitting || redirecting}
          className="flex min-h-[44px] w-full cursor-pointer items-center justify-center gap-2 rounded-xl bg-[#18181B] px-4 py-2.5 text-[14px] font-semibold text-white transition-colors hover:bg-[#27272A] disabled:cursor-wait disabled:opacity-70"
        >
          {submitting ? (
            <>
              <Loader2 className="h-4 w-4 animate-spin" />
              <span>
                {tab === "login" ? "Đang đăng nhập..." : "Đang tạo tài khoản..."}
              </span>
            </>
          ) : (
            <span>{tab === "login" ? "Đăng nhập" : "Tạo tài khoản"}</span>
          )}
        </button>
      </form>

      {/* Divider */}
      <div className="my-5 flex items-center gap-3">
        <div className="h-px flex-1 bg-[#E7E6E2]" />
        <span className="text-[11.5px] font-medium text-[#A1A1AA]">HOẶC</span>
        <div className="h-px flex-1 bg-[#E7E6E2]" />
      </div>

      {/* Google OAuth Login Button (identity only) */}
      <button
        type="button"
        onClick={handleGoogleLogin}
        disabled={redirecting || submitting}
        className="flex min-h-[44px] w-full cursor-pointer items-center justify-center gap-3 rounded-xl border border-[#D4D4D8] bg-white px-4 py-2.5 text-[14px] font-semibold text-[#18181B] shadow-2xs transition-[background-color,border-color,transform] duration-150 hover:border-[#A1A1AA] hover:bg-[#FAF9F7] active:scale-[0.99] disabled:cursor-wait disabled:opacity-70"
      >
        {redirecting ? (
          <>
            <Loader2 className="h-4 w-4 animate-spin text-[#2563EB]" />
            <span>Đang chuyển hướng tới Google...</span>
          </>
        ) : (
          <>
            <svg
              aria-hidden="true"
              viewBox="0 0 24 24"
              className="h-5 w-5 shrink-0"
            >
              <path
                fill="#4285F4"
                d="M23.49 12.27c0-.79-.07-1.54-.2-2.27H12v4.3h6.45a5.52 5.52 0 0 1-2.39 3.62v3h3.87c2.26-2.08 3.56-5.15 3.56-8.65z"
              />
              <path
                fill="#34A853"
                d="M12 24c3.24 0 5.95-1.07 7.93-2.91l-3.87-3c-1.07.72-2.44 1.15-4.06 1.15-3.12 0-5.77-2.11-6.71-4.95H1.29v3.1A12 12 0 0 0 12 24z"
              />
              <path
                fill="#FBBC05"
                d="M5.29 14.29A7.22 7.22 0 0 1 4.91 12c0-.79.14-1.56.38-2.29v-3.1H1.29A12 12 0 0 0 0 12c0 1.94.46 3.77 1.29 5.39l4-3.1z"
              />
              <path
                fill="#EA4335"
                d="M12 4.77c1.76 0 3.34.61 4.58 1.8l3.44-3.44C17.95 1.19 15.24 0 12 0A12 12 0 0 0 1.29 6.61l4 3.1c.94-2.84 3.59-4.94 6.71-4.94z"
              />
            </svg>
            <span>Tiếp tục với Google</span>
          </>
        )}
      </button>

      <p className="mt-4 text-center text-[11.5px] text-[#71717A]">
        Đăng nhập Google chỉ dùng để xác thực tài khoản (không yêu cầu quyền
        Google Drive cá nhân của bạn).
      </p>
    </div>
  );
}
