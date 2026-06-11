import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "금칙 영상 검수",
  description: "방송심의 기준 기반 영상 자동 검수 도구",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="ko">
      <body>{children}</body>
    </html>
  );
}
