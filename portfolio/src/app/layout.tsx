import type { Metadata, Viewport } from "next";
import { Inter } from "next/font/google";
import "./globals.css";
import { Navbar } from "@/components/Navbar";
import { Footer } from "@/components/Footer";
import { StickyCta } from "@/components/StickyCta";
import { getPortfolioContent } from "@/lib/api";

const inter = Inter({
  subsets: ["latin"],
  display: "swap",
  variable: "--font-inter",
});

export const viewport: Viewport = {
  themeColor: "#0f766e",
  width: "device-width",
  initialScale: 1,
};

export async function generateMetadata(): Promise<Metadata> {
  const { site } = await getPortfolioContent();

  return {
    metadataBase: new URL(site.url),
    title: { default: site.title, template: "%s | PosBuzz" },
    description: site.description,
    keywords: site.keywords,
    authors: [{ name: site.author, url: site.url }],
    robots: { index: true, follow: true },
    openGraph: {
      type: "website",
      locale: "en_US",
      title: site.title,
      description: site.description,
      siteName: site.name,
      images: [{ url: site.ogImage || "/og-image.png", width: 1200, height: 630, alt: "PosBuzz POS software for shops" }],
    },
    twitter: {
      card: "summary_large_image",
      title: site.title,
      description: site.description,
      images: [site.ogImage || "/og-image.png"],
    },
    manifest: "/manifest.json",
    icons: {
      icon: [
        { url: "/favicon.ico", sizes: "any" },
        { url: "/icon-192.png", type: "image/png", sizes: "192x192" },
      ],
      apple: "/apple-touch-icon.png",
    },
  };
}

export default async function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  const { site } = await getPortfolioContent();

  return (
    <html lang="en" className={inter.variable}>
      <body className="min-h-screen antialiased selection:bg-brand selection:text-white">
        <a
          href="#main"
          className="sr-only focus:not-sr-only focus:fixed focus:left-2 focus:top-2 focus:z-50 focus:rounded-lg focus:bg-white focus:px-4 focus:py-2"
        >
          Skip to content
        </a>
        <Navbar phone={site.phone} />
        <main id="main">{children}</main>
        <Footer site={site} />
        <StickyCta phone={site.phone} />
      </body>
    </html>
  );
}
