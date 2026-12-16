import type { Metadata } from "next";
import { getPortfolioContent } from "@/lib/api";
import { FEATURE_GROUPS } from "@/lib/constants";
import { CtaButtons } from "@/components/CtaButtons";

export const metadata: Metadata = {
  title: "Features",
  description: "Billing, stock, dues, branches, staff roles and an online store. Every PosBuzz feature, grouped by what you need to do.",
  alternates: { canonical: "/features" },
};

export default async function FeaturesPage() {
  const { site } = await getPortfolioContent();

  return (
    <>
      <section className="bg-surface-alt">
        <div className="container-page py-12 md:py-16">
          <p className="eyebrow">Features</p>
          <h1 className="h1 mt-3 max-w-3xl">Everything PosBuzz does, grouped by the job</h1>
          <p className="mt-4 max-w-2xl text-lg text-muted">
            Sell, stock, money, grow and control. Some items depend on your plan, as noted.
          </p>
          <nav aria-label="Feature groups" className="mt-6 flex flex-wrap gap-3">
            {FEATURE_GROUPS.map((group) => (
              <a key={group.id} href={`#${group.id}`} className="rounded-full border border-field bg-white px-4 py-2 text-base font-medium hover:border-ink">
                {group.title}
              </a>
            ))}
          </nav>
        </div>
      </section>

      {FEATURE_GROUPS.map((group, index) => (
        <section key={group.id} id={group.id} className={`section scroll-mt-20 ${index % 2 ? "bg-surface-alt" : ""}`}>
          <div className="container-page">
            <h2 className="h2">{group.title}</h2>
            <p className="mt-2 max-w-2xl text-lg text-muted">{group.intro}</p>
            <div className="mt-8 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
              {group.items.map((item) => (
                <div key={item.title} className="card">
                  <h3 className="h3">{item.title}</h3>
                  <p className="mt-2 text-base text-muted">{item.text}</p>
                </div>
              ))}
            </div>
          </div>
        </section>
      ))}

      <section className="section">
        <div className="container-page">
          <h2 className="h2 mb-6">Want to see it working?</h2>
          <CtaButtons phone={site.phone} place="features" />
        </div>
      </section>
    </>
  );
}
