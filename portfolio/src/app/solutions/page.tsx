import type { Metadata } from "next";
import { Check } from "lucide-react";
import { getPortfolioContent } from "@/lib/api";
import { SHOP_TYPES } from "@/lib/constants";
import { CtaButtons } from "@/components/CtaButtons";

export const metadata: Metadata = {
  title: "Solutions for every kind of shop",
  description: "PosBuzz fits grocery stores, pharmacies, apparel shops, electronics, restaurants and any other store that sells over a counter.",
  alternates: { canonical: "/solutions" },
};

export default async function SolutionsPage() {
  const { site } = await getPortfolioContent();

  return (
    <>
      <section className="bg-surface-alt">
        <div className="container-page py-12 md:py-16">
          <p className="eyebrow">Solutions</p>
          <h1 className="h1 mt-3 max-w-3xl">One system for any kind of shop</h1>
          <p className="mt-4 max-w-2xl text-lg text-muted">
            The same features work across shop types. Here is how they help in each.
          </p>
        </div>
      </section>

      <section className="section">
        <div className="container-page grid gap-6 md:grid-cols-2">
          {SHOP_TYPES.map((type) => (
            <article key={type.id} id={type.id} className="card scroll-mt-20">
              <h2 className="h3">{type.title}</h2>
              <p className="mt-2 text-base text-muted">{type.text}</p>
              <ul className="mt-4 space-y-2">
                {type.uses.map((use) => (
                  <li key={use} className="flex items-start gap-2 text-base">
                    <Check className="mt-1 h-4 w-4 shrink-0 text-brand" aria-hidden="true" />
                    {use}
                  </li>
                ))}
              </ul>
            </article>
          ))}
        </div>
      </section>

      <section className="section bg-surface-alt">
        <div className="container-page">
          <h2 className="h2 mb-6">Tell us about your shop</h2>
          <CtaButtons phone={site.phone} place="solutions" />
        </div>
      </section>
    </>
  );
}
