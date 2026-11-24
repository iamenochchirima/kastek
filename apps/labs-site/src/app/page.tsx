import type { Metadata } from "next";
import { LabsLanding } from "@/components/landing/landing-page";

export const metadata: Metadata = {
  title: "KasiTek Labs | Good ideas. Real working tools.",
  description:
    "AI agents, business growth tools and white-label client workspaces, built by KasiTek Labs.",
  openGraph: {
    title: "KasiTek Labs | Good ideas. Real working tools.",
    description:
      "AI agents, business growth tools and white-label client workspaces, built by KasiTek Labs.",
    type: "website",
  },
};

export default function LabsLandingPage() {
  const telegramUrl = process.env.NEXT_PUBLIC_AGENTS_TELEGRAM_DEMO_URL?.trim() || null;
  return <LabsLanding telegramUrl={telegramUrl} />;
}
