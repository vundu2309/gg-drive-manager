import { Suspense } from "react";
import type { Metadata } from "next";
import { LoginCard } from "@/components/LoginCard";

export const metadata: Metadata = {
  title: "Đăng nhập — DriveFlow",
  description:
    "Đăng nhập bằng tài khoản Google để sử dụng DriveFlow — quản lý Google Drive thông minh với AI.",
};

export default function LoginPage() {
  return (
    <main className="flex min-h-[100dvh] flex-col items-center justify-center bg-[#F7F7F5] px-4 py-10">
      <Suspense
        fallback={
          <div className="h-[380px] w-full max-w-[420px] animate-pulse rounded-2xl border border-[#E7E6E2] bg-white" />
        }
      >
        <LoginCard />
      </Suspense>
      <p className="mt-6 text-center text-[12px] text-[#71717A]">
        DriveFlow yêu cầu đăng nhập tài khoản Google để truy cập Google Drive của
        bạn.
      </p>
    </main>
  );
}
