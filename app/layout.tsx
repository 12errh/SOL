import type { Metadata } from "next";
import { DM_Sans } from "next/font/google";
import "./globals.css";

const dmSans = DM_Sans({
  subsets: ["latin"],
  weight: ["400", "500", "600"],
  variable: "--font-dm-sans",
  display: "swap",
});

export const metadata: Metadata = {
  title: "Sol",
  description:
    "A minimal real-time voice friend and live speech translator centered on a reactive particle bust over a pure black canvas.",
  openGraph: {
    title: "Sol",
    description:
      "A minimal real-time voice friend and live speech translator centered on a reactive particle bust over a pure black canvas.",
    type: "website",
  },
  twitter: {
    card: "summary_large_image",
    title: "Sol",
    description:
      "A minimal real-time voice friend and live speech translator centered on a reactive particle bust over a pure black canvas.",
  },
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" className={`${dmSans.variable} bg-black`}>
      <body
        suppressHydrationWarning
        className="font-[family-name:var(--font-dm-sans)] bg-black text-white antialiased overflow-hidden"
      >
        {children}
      </body>
    </html>
  );
}
