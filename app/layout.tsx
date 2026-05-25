import type { Metadata } from "next";
import { geistSans, geistMono, notoDevanagari } from "@/lib/fonts";
import "./globals.css";

export const metadata: Metadata = {
  title: "Bluegate Stepper",
  description: "Devanagari ASCII shader with cycling status stepper",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="en"
      className={`${geistSans.variable} ${geistMono.variable} ${notoDevanagari.variable}`}
    >
      <body>{children}</body>
    </html>
  );
}
