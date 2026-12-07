import type { Metadata } from "next";
import { Plus_Jakarta_Sans, Geist_Mono } from "next/font/google";
import "./globals.css";

const plusJakarta = Plus_Jakarta_Sans({
  variable: "--font-sans",
  subsets: ["latin", "vietnamese"],
  weight: ["400", "500", "600", "700"],
});

const geistMono = Geist_Mono({
  variable: "--font-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "DriveFlow — Quản lý Google Drive thông minh với AI",
  description:
    "Web app quản lý Google Drive hiện đại: duyệt file Grid/List, xem trước nhanh, kéo thả tải lên và tìm kiếm tệp bằng ngôn ngữ tự nhiên với AI.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="vi"
      className={`${plusJakarta.variable} ${geistMono.variable} h-full antialiased`}
    >
      <body className="h-full bg-[#F7F7F5] text-[#18181B] font-sans selection:bg-blue-600/15 selection:text-blue-900">
        {children}
      </body>
    </html>
  );
}
