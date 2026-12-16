import { Faq, HOURS, SiteConfig } from "@/lib/constants";

interface JsonLdProps {
  site: SiteConfig;
  faqs?: Faq[];
}

/** Structured data that matches what is visible on the page. No ratings, offers or search actions. */
export function JsonLd({ site, faqs }: JsonLdProps) {
  const organization = {
    "@context": "https://schema.org",
    "@type": "Organization",
    name: site.name,
    url: site.url,
    logo: `${site.url}/icon-512.png`,
    email: site.contactEmail,
    ...(site.address
      ? { address: { "@type": "PostalAddress", addressLocality: site.address } }
      : {}),
    contactPoint: {
      "@type": "ContactPoint",
      telephone: site.phone,
      contactType: "sales",
      hoursAvailable: HOURS,
    },
  };

  const software = {
    "@context": "https://schema.org",
    "@type": "SoftwareApplication",
    name: "PosBuzz",
    applicationCategory: "BusinessApplication",
    operatingSystem: "Web",
    description: site.description,
  };

  const faqPage = faqs?.length
    ? {
        "@context": "https://schema.org",
        "@type": "FAQPage",
        mainEntity: faqs.map((faq) => ({
          "@type": "Question",
          name: faq.question,
          acceptedAnswer: { "@type": "Answer", text: faq.answer },
        })),
      }
    : null;

  return (
    <>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(organization) }} />
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(software) }} />
      {faqPage && (
        <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(faqPage) }} />
      )}
    </>
  );
}
