import type { Metadata } from "next";
import { getPortfolioContent } from "@/lib/api";
import { HARDWARE } from "@/lib/constants";
import { CtaButtons } from "@/components/CtaButtons";

export const metadata: Metadata = {
  title: "Hardware",
  description: "What you need at the counter: a device with a browser, a thermal printer for receipts, a barcode scanner and a label printer.",
  alternates: { canonical: "/hardware" },
};

export default async function HardwarePage() {
  const { site } = await getPortfolioContent();

  return (
    <>
      <section className="bg-surface-alt">
        <div className="container-page py-12 md:py-16">
          <p className="eyebrow">Hardware</p>
          <h1 className="h1 mt-3 max-w-3xl">What you need at the counter</h1>
          <p className="mt-4 max-w-2xl text-lg text-muted">
            A device with a browser is enough to start. Add a receipt printer and a scanner when you are ready.
          </p>
        </div>
      </section>

      <section className="section">
        <div className="container-page grid gap-5 md:grid-cols-2">
          {HARDWARE.map((item) => (
            <div key={item.title} className="card">
              <h2 className="h3">{item.title}</h2>
              <p className="mt-2 text-base">{item.text}</p>
              <p className="mt-3 text-base text-muted">{item.note}</p>
            </div>
          ))}
        </div>
      </section>

      <section className="section bg-surface-alt">
        <div className="container-page">
          <h2 className="h2 mb-2">Not sure what to buy?</h2>
          <p className="mb-6 max-w-xl text-lg text-muted">Call us before you buy and we will confirm the model works.</p>
          <CtaButtons phone={site.phone} place="hardware" />
        </div>
      </section>
    </>
  );
}
