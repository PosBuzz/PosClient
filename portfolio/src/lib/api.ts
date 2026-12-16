import { SITE_CONFIG, SiteConfig } from "./constants";

/**
 * Site settings (address, phone, email, URL) come from the PosBuzz backend CMS
 * (`/api/v1/public/portfolio/content`), managed by super admins. Page copy is
 * reviewed and kept in `constants.ts`, so unreviewed CMS text can never put an
 * unsupported claim back on the site. If the API is unreachable, the bundled
 * settings are used.
 */

// Local dev default matches the backend's own PORT=8000; deployments set
// BACKEND_API_URL explicitly (http://backend:8000/api/v1 under compose).
const API_BASE_URL = (
  process.env.BACKEND_API_URL ||
  process.env.NEXT_PUBLIC_API_BASE_URL ||
  "http://localhost:8000/api/v1"
).replace(/\/+$/, "");

// How long a rendered page may serve cached CMS content before revalidating.
const REVALIDATE_SECONDS = Number(process.env.CMS_REVALIDATE_SECONDS || 300);

export interface PortfolioContent {
  site: SiteConfig;
}

interface ApiSettings {
  site_name?: string;
  title?: string;
  description?: string;
  keywords?: string[];
  og_image?: string;
  author?: string;
  url?: string;
  contact_email?: string;
  phone?: string;
  address?: string | null;
}

interface ApiContent {
  settings: ApiSettings | null;
}

const mapSettings = (settings: ApiSettings | null): SiteConfig => ({
  ...SITE_CONFIG,
  ...(settings?.site_name ? { name: settings.site_name } : {}),
  ...(settings?.title ? { title: settings.title } : {}),
  ...(settings?.description ? { description: settings.description } : {}),
  ...(settings?.keywords?.length ? { keywords: settings.keywords } : {}),
  ...(settings?.og_image ? { ogImage: settings.og_image } : {}),
  ...(settings?.author ? { author: settings.author } : {}),
  ...(settings?.url ? { url: settings.url } : {}),
  ...(settings?.contact_email ? { contactEmail: settings.contact_email } : {}),
  ...(settings?.phone ? { phone: settings.phone } : {}),
  ...(settings?.address ? { address: settings.address } : {}),
});

export async function getPortfolioContent(): Promise<PortfolioContent> {
  try {
    const response = await fetch(`${API_BASE_URL}/public/portfolio/content`, {
      next: { revalidate: REVALIDATE_SECONDS, tags: ["portfolio-content"] },
    });

    if (!response.ok) {
      throw new Error(`CMS responded with ${response.status}`);
    }

    const data = (await response.json()) as ApiContent;
    return { site: mapSettings(data.settings) };
  } catch (error) {
    console.error("[portfolio] CMS fetch failed, serving bundled settings:", error);
    return { site: SITE_CONFIG };
  }
}

export interface LeadPayload {
  type: "CONTACT" | "DEMO";
  name: string;
  phone: string;
  email?: string;
  business_name?: string;
  industry?: string;
  locations?: string;
  message?: string;
  source_page?: string;
  company_website?: string;
}

export class LeadError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

/** Server-side only: called by the /api/leads route handler. */
export async function submitLead(payload: LeadPayload, clientIp?: string) {
  const response = await fetch(`${API_BASE_URL}/public/portfolio/leads`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(clientIp ? { "X-Forwarded-For": clientIp } : {}),
    },
    body: JSON.stringify(payload),
    cache: "no-store",
  });

  if (!response.ok) {
    let message = `Lead submission failed with ${response.status}`;
    try {
      const body = (await response.json()) as { message?: string | string[] };
      if (body?.message) {
        message = Array.isArray(body.message) ? body.message.join(", ") : body.message;
      }
    } catch {
      /* keep the default message */
    }
    throw new LeadError(response.status, message);
  }

  return response.json();
}
