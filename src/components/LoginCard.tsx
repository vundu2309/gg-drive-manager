"use client";

import { useState } from "react";
import { useSearchParams } from "next/navigation";
import {
  AlertCircle,
  HardDrive,
  Loader2,
  Lock,
  ShieldCheck,
  Sparkles,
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
    "Phiên đăng nhập của bạn đã hết hạn. Vui lòng đăng nhập lại bằng Google.",
};

export function LoginCard() {
  const searchParams = useSearchParams();
  const authError = searchParams.get("authError");
  const [redirecting, setRedirecting] = useState(false);

  const errorMessage = authError
    ? AUTH_ERROR_MESSAGES[authError] ||
      `Đăng nhập Google thất bại (${authError}). Vui lòng thử lại.`
    : null;

  function handleGoogleLogin() {
    setRedirecting(true);
    window.location.assign("/api/auth/google");
  }

  return (
    <div className="w-full max-w-[420px] rounded-2xl border border-[#E7E6E2] bg-white p-6 shadow-sm sm:p-8">
      {/* Brand Header */}
      <div className="flex flex-col items-center text-center">
        <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[#2563EB] text-white shadow-sm">
          <HardDrive className="h-6 w-6" />
        </div>
        <h1 className="mt-4 text-[22px] font-semibold tracking-tight text-[#18181B]">
          Đăng nhập DriveFlow
        </h1>
        <p className="mt-1.5 text-[13.5px] leading-relaxed text-[#52525B]">
          Kết nối tài khoản Google để quản lý Google Drive, Google Photos và tìm
          kiếm tệp thông minh bằng AI.
        </p>
      </div>

      {/* Error Alert */}
      {errorMessage && (
        <div
          role="alert"
          className="mt-5 flex items-start gap-2.5 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-[12.5px] leading-relaxed text-rose-700"
        >
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
          <span>{errorMessage}</span>
        </div>
      )}

      {/* Primary Google OAuth Button */}
      <div className="mt-6">
        <button
          type="button"
          onClick={handleGoogleLogin}
          disabled={redirecting}
          className="flex min-h-[46px] w-full cursor-pointer items-center justify-center gap-3 rounded-xl border border-[#D4D4D8] bg-white px-4 py-2.5 text-[14px] font-semibold text-[#18181B] shadow-2xs transition-[background-color,border-color,transform] duration-150 hover:border-[#A1A1AA] hover:bg-[#FAF9F7] active:scale-[0.99] disabled:cursor-wait disabled:opacity-70"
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
              <span>Đăng nhập bằng Google</span>
            </>
          )}
        </button>
      </div>

      {/* Capability Highlights */}
      <div className="mt-6 space-y-3 border-t border-[#F2F1ED] pt-5">
        <div className="flex items-start gap-2.5 text-[12.5px] text-[#52525B]">
          <Sparkles className="mt-0.5 h-4 w-4 shrink-0 text-indigo-600" />
          <span>
            <strong className="font-medium text-[#18181B]">
              Trợ lý AI ngữ nghĩa:
            </strong>{" "}
            Tìm tệp bằng tiếng Việt, xem AI suy luận và phân tích ảnh/video.
          </span>
        </div>
        <div className="flex items-start gap-2.5 text-[12.5px] text-[#52525B]">
          <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
          <span>
            <strong className="font-medium text-[#18181B]">
              Safe Mode riêng tư:
            </strong>{" "}
            Ẩn toàn bộ ảnh thu nhỏ và xem trước khi làm việc nơi công cộng.
          </span>
        </div>
        <div className="flex items-start gap-2.5 text-[12.5px] text-[#52525B]">
          <Lock className="mt-0.5 h-4 w-4 shrink-0 text-[#71717A]" />
          <span>
            <strong className="font-medium text-[#18181B]">
              Xác thực OAuth 2.0:
            </strong>{" "}
            Phiên đăng nhập lưu trong cookie mã hóa{" "}
            <code className="rounded bg-black/[0.05] px-1 py-0.5 font-mono text-[11px] text-[#18181B]">
              httpOnly
            </code>
            , chỉ truy cập khi bạn cho phép.
          </span>
        </div>
      </div>
    </div>
  );
}
