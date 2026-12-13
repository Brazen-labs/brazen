import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";
import Providers from "./providers";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  metadataBase: new URL("https://brazen.vercel.app"),
  title: "Brazen — Gasless cross-chain stablecoin settlement",
  description:
    "Move stablecoins across chains, gaslessly, in seconds. Settlement infrastructure other agents can pay through.",
  openGraph: {
    title: "Brazen — Gasless cross-chain stablecoin settlement",
    description:
      "Stellar Soroban smart contracts, AI-routed cross-chain USDC rails for humans and autonomous agents.",
    siteName: "Brazen",
    type: "website",
  },
  twitter: {
    card: "summary_large_image",
    title: "Brazen — Gasless cross-chain stablecoin settlement",
    description:
      "Stellar Soroban smart contracts, AI-routed cross-chain USDC rails for humans and autonomous agents.",
  },
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="en"
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}
    >
      <body className="min-h-full flex flex-col">
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
