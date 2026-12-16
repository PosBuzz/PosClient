import type { Metadata } from "next";
import { getPortfolioContent } from "@/lib/api";
import { HOURS, telHref } from "@/lib/constants";

export const metadata: Metadata = {
  title: "About",
  description: "PosBuzz is point of sale software for shops, made in Dhaka, Bangladesh.",
  alternates: { canonical: "/about" },
};

export default async function AboutPage() {
  const { site } = await getPortfolioContent();

  return (
    <section className="section">
      <div className="container-page max-w-3xl">
        <p className="eyebrow">About</p>
        <h1 className="h1 mt-3">Point of sale software for shops</h1>
        <p className="mt-6 text-lg">
          PosBuzz brings billing, stock, dues and reports into one system. It runs in a web browser, so it works on a
          computer, tablet or phone without installing anything.
        </p>
        <p className="mt-4 text-lg">
          {site.name} is made by {site.author}
          {site.address ? ` in ${site.address}` : ""}.
        </p>
        <div className="card mt-8">
          <h2 className="h3">Reach us</h2>
          <ul className="mt-3 space-y-2 text-base">
            <li>
              Phone: <a href={telHref(site.phone)} className="font-semibold underline">{site.phone}</a> (open {HOURS})
            </li>
            <li>
              Email: <a href={`mailto:${site.contactEmail}`} className="underline">{site.contactEmail}</a>
            </li>
            {site.address && <li>Address: {site.address}</li>}
          </ul>
        </div>
      </div>
    </section>
  );
}
