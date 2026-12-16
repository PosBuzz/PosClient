import { MetadataRoute } from "next";
import { getPortfolioContent } from "@/lib/api";

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const { site } = await getPortfolioContent();
  const baseUrl = site.url.replace(/\/+$/, "");
  const lastModified = new Date();

  return [
    { path: "", priority: 1.0 },
    { path: "/features", priority: 0.9 },
    { path: "/solutions", priority: 0.9 },
    { path: "/hardware", priority: 0.7 },
    { path: "/about", priority: 0.5 },
    { path: "/contact", priority: 0.8 },
  ].map(({ path, priority }) => ({
    url: `${baseUrl}${path}`,
    lastModified,
    changeFrequency: "monthly" as const,
    priority,
  }));
}
