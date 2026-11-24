import type { Metadata } from "next";
import Link from "next/link";
import { Footer } from "@/components/landing/footer";
import { LandingImage } from "@/components/landing/landing-image";
import { PlaygroundSection } from "@/components/landing/playground-section";
import "@/components/landing/styles/index.css";

export const metadata: Metadata = {
  title: "Agents Playground | KasiTek Labs",
  description: "Explore sample agent conversations, sources, customer support and bookings.",
};

export default function PlaygroundPage() {
  const telegramUrl = process.env.NEXT_PUBLIC_AGENTS_TELEGRAM_DEMO_URL?.trim() || null;
  return (
    <main className="labs-landing playground-page" id="top">
      <a className="skip-link" href="#playground">Skip to playground</a>
      <header className="pg-page-header container">
        <Link className="wordmark" href="/" aria-label="KasiTek Labs home">
          <LandingImage src="/labs-landing/assets/logo.png" alt="" width="29" height="29" />
          <span>KasiTek <small>Labs</small></span>
        </Link>
        <nav aria-label="Main navigation">
          <Link href="/#products">Products</Link>
          <Link href="/contact">Let’s talk ↗</Link>
        </nav>
      </header>
      <PlaygroundSection telegramUrl={telegramUrl} />
      <Footer />
    </main>
  );
}
