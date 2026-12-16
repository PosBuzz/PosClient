import type { Metadata } from "next";
import Link from "next/link";
import Image from "next/image";
import { ArrowRight } from "lucide-react";
import { getPortfolioContent } from "@/lib/api";
import { FAQS, FEATURE_GROUPS, PAINS, SHOP_TYPES, STEPS, HOURS, telHref } from "@/lib/constants";
import { CtaButtons } from "@/components/CtaButtons";
import { Faq } from "@/components/Faq";
import { JsonLd } from "@/components/JsonLd";
import { LeadForm } from "@/components/LeadForm";

export const metadata: Metadata = {
  alternates: { canonical: "/" },
};

const HIGHLIGHTS = [
  { title: "Fast billing", text: "Search or scan, split the payment, print the receipt.", href: "/features#sell" },
  { title: "Stock and expiry", text: "Batches, low stock alerts and a list of items expiring within 30 days.", href: "/features#stock" },
  { title: "Baki and supplier dues", text: "Who owes you, and who you owe, with every payment recorded.", href: "/features#money" },
  { title: "bKash, Nagad, card, cash", text: "Take one sale in several payment methods and see each total.", href: "/features#sell" },
  { title: "Branches and staff roles", text: "Each branch has its own stock. Each person sees only what you allow.", href: "/features#control" },
  { title: "Online store", text: "Sell on your own website and manage web orders beside counter sales.", href: "/features#grow" },
];

export default async function HomePage() {
  const { site } = await getPortfolioContent();

  return (
    <>
      <JsonLd site={site} faqs={FAQS} />

      {/* Hero */}
      <section className="bg-surface-alt">
        <div className="container-page grid items-center gap-10 py-12 md:grid-cols-2 md:py-20">
          <div>
            <p className="eyebrow">POS software for shops</p>
            <h1 className="h1 mt-3">Know your stock, your cash and your baki, from your phone.</h1>
            <p className="mt-5 max-w-xl text-lg text-muted">
              PosBuzz is one system for billing, stock and dues. It fits any shop that sells products over a counter.
            </p>
            <div className="mt-8">
              <CtaButtons phone={site.phone} place="hero" />
              <p className="mt-4">
                <a href="#tour" className="text-base font-semibold text-brand underline">
                  Watch the 60-second tour
                </a>
              </p>
            </div>
          </div>
          <div className="relative">
            <Image
              src="/screens/dashboard-d.png"
              alt="PosBuzz dashboard showing today's sales, low stock and expiring items"
              width={1280}
              height={800}
              priority
              sizes="(min-width: 768px) 50vw, 100vw"
              className="rounded-xl border border-line shadow-xl"
            />
            <Image
              src="/screens/dashboard-m.png"
              alt="The same dashboard on a phone"
              width={390}
              height={844}
              sizes="140px"
              className="absolute -bottom-6 right-2 hidden w-28 rounded-xl border-4 border-white shadow-xl sm:block md:w-32"
            />
          </div>
        </div>
      </section>

      {/* Pain strip */}
      <section className="section">
        <div className="container-page">
          <p className="eyebrow">Sound familiar?</p>
          <h2 className="h2 mt-2 max-w-2xl">The four problems shop owners tell us about</h2>
          <div className="mt-10 grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
            {PAINS.map((pain) => (
              <div key={pain.title} className="card">
                <h3 className="h3">{pain.title}</h3>
                <p className="mt-2 text-base text-muted">{pain.text}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* How it works */}
      <section className="section bg-surface-alt">
        <div className="container-page">
          <p className="eyebrow">How it works</p>
          <h2 className="h2 mt-2 max-w-2xl">Three steps from empty shelf to daily report</h2>
          <ol className="mt-10 grid gap-8 md:grid-cols-3">
            {STEPS.map((step, index) => (
              <li key={step.title}>
                <div className="mb-3 flex h-9 w-9 items-center justify-center rounded-full bg-brand text-base font-bold text-white" aria-hidden="true">
                  {index + 1}
                </div>
                <h3 className="h3">{step.title}</h3>
                <p className="mt-2 text-base text-muted">{step.text}</p>
                <Image
                  src={step.image}
                  alt={step.alt}
                  width={1280}
                  height={800}
                  sizes="(min-width: 768px) 33vw, 100vw"
                  className="mt-4 aspect-[8/5] w-full rounded-lg border border-line object-cover object-top"
                />
              </li>
            ))}
          </ol>
          <p className="mt-8 text-base text-muted">Screens show a demo shop with sample data.</p>
        </div>
      </section>

      {/* Tour video: click to play, no sound, captions are part of the picture */}
      <section id="tour" className="section scroll-mt-16">
        <div className="container-page max-w-4xl">
          <p className="eyebrow">Tour</p>
          <h2 className="h2 mt-2">See it in 60 seconds</h2>
          <video
            className="mt-8 w-full rounded-xl border border-line shadow-lg"
            controls
            preload="none"
            playsInline
            poster="/tour-poster.jpg"
            aria-describedby="tour-text"
          >
            <source src="/tour.mp4" type="video/mp4" />
          </video>
          <p id="tour-text" className="mt-4 text-base text-muted">
            A silent tour of a demo shop with captions: the dashboard, products with barcodes, stock batches with
            expiry warnings, the counter screen, the sales list, quotations and business reports.
          </p>
        </div>
      </section>

      {/* Highlights */}
      <section className="section">
        <div className="container-page">
          <p className="eyebrow">What you get</p>
          <h2 className="h2 mt-2 max-w-2xl">Everything a counter needs, in one place</h2>
          <div className="mt-10 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
            {HIGHLIGHTS.map((item) => (
              <Link key={item.title} href={item.href} className="card block transition hover:border-field">
                <h3 className="h3">{item.title}</h3>
                <p className="mt-2 text-base text-muted">{item.text}</p>
                <span className="mt-4 inline-flex items-center gap-1 text-base font-semibold text-brand">
                  Details <ArrowRight className="h-4 w-4" aria-hidden="true" />
                </span>
              </Link>
            ))}
          </div>
          <p className="mt-6 text-base text-muted">
            See all {FEATURE_GROUPS.reduce((n, g) => n + g.items.length, 0)} features on the{" "}
            <Link href="/features" className="font-semibold text-brand underline">features page</Link>.
          </p>
        </div>
      </section>

      {/* Shop types */}
      <section className="section bg-surface-alt">
        <div className="container-page">
          <p className="eyebrow">Any kind of shop</p>
          <h2 className="h2 mt-2 max-w-2xl">If you sell over a counter, PosBuzz fits</h2>
          <ul className="mt-8 flex flex-wrap gap-3">
            {SHOP_TYPES.map((type) => (
              <li key={type.id}>
                <Link href={`/solutions#${type.id}`} className="inline-block rounded-full border border-field bg-white px-4 py-2 text-base font-medium hover:border-ink">
                  {type.title}
                </Link>
              </li>
            ))}
          </ul>
        </div>
      </section>

      {/* Proof from the product */}
      <section className="section">
        <div className="container-page grid gap-10 md:grid-cols-2">
          <div>
            <p className="eyebrow">What you can check</p>
            <h2 className="h2 mt-2">Plain facts about the product</h2>
            <ul className="mt-6 space-y-3 text-base">
              <li>Payment methods: cash, card, cheque, bank transfer and mobile money (bKash, Nagad, Rocket).</li>
              <li>Receipts: thermal printer through the PosBuzz print agent, or A4, A5 and A6 PDF.</li>
              <li>Stock: variants, batches with expiry dates, serial numbers and warranty.</li>
              <li>Staff: roles and permissions, so each person sees only the screens you allow.</li>
              <li>Works in any modern browser, on a computer, tablet or phone. It needs an internet connection.</li>
            </ul>
          </div>
          <div id="support">
            <p className="eyebrow">Setup and support</p>
            <h2 className="h2 mt-2">You are not left alone with it</h2>
            <ul className="mt-6 space-y-3 text-base">
              <li>We help you get started. Call us and tell us about your shop.</li>
              <li>A step-by-step manual covers every screen.</li>
              <li>
                Call <a href={telHref(site.phone)} className="font-semibold underline">{site.phone}</a>, open {HOURS}.
              </li>
              <li>Prefer to be called? Send a request and we will call you back soon.</li>
            </ul>
          </div>
        </div>
      </section>

      {/* FAQ */}
      <section className="section bg-surface-alt">
        <div className="container-page max-w-3xl">
          <p className="eyebrow">Questions</p>
          <h2 className="h2 mt-2 mb-8">Before you call</h2>
          <Faq items={FAQS} />
        </div>
      </section>

      {/* Final CTA */}
      <section className="section" id="request">
        <div className="container-page grid items-start gap-10 md:grid-cols-2">
          <div>
            <h2 className="h2">Talk to us about your shop</h2>
            <p className="mt-4 max-w-md text-lg text-muted">
              Call and we will show you the system on a demo shop. Or leave your number and we will call you back.
            </p>
            <div className="mt-6">
              <a href={telHref(site.phone)} className="text-2xl font-bold text-brand underline" data-event="call-tap-final">
                {site.phone}
              </a>
              <p className="mt-1 text-base text-muted">Open {HOURS}</p>
            </div>
          </div>
          <LeadForm phone={site.phone} />
        </div>
      </section>
    </>
  );
}
