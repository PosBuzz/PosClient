import { NextRequest, NextResponse } from "next/server";
import { LeadError, LeadPayload, submitLead } from "@/lib/api";

export const dynamic = "force-dynamic";

/**
 * Server-side proxy for the callback form. Keeping the call on the server means
 * the browser never talks to the backend directly, so the API origin stays
 * private and no CORS allowance is needed for the marketing site. The visitor's
 * IP is forwarded so the backend's rate limit counts each visitor separately.
 */
export async function POST(request: NextRequest) {
  let body: Partial<LeadPayload>;

  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ message: "Invalid request" }, { status: 400 });
  }

  if (!body?.name?.trim() || !body?.phone?.trim()) {
    return NextResponse.json(
      { message: "Please enter your name and phone number." },
      { status: 400 },
    );
  }

  const clientIp = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();

  try {
    await submitLead(
      {
        type: "DEMO",
        name: body.name.trim(),
        phone: body.phone.trim(),
        email: body.email?.trim() || undefined,
        business_name: body.business_name?.trim() || undefined,
        industry: body.industry,
        locations: body.locations,
        message: body.message?.trim() || undefined,
        source_page: body.source_page,
        company_website: body.company_website,
      },
      clientIp,
    );

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error("[portfolio] lead submission failed:", error);
    if (error instanceof LeadError && error.status >= 400 && error.status < 500) {
      return NextResponse.json(
        {
          message:
            error.status === 429
              ? "Too many requests from your connection. Please call us instead."
              : error.message,
        },
        { status: error.status },
      );
    }
    return NextResponse.json(
      { message: "We could not send your request. Please call us instead." },
      { status: 502 },
    );
  }
}
