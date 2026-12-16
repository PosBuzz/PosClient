# PosBuzz portfolio site: redesign research and plan

As of 2026-12-16. Scope: the `portfolio/` Next.js app (posbuzz.com), not the POS app, admin or storefront.

## 1. Summary

Rebuild the site around one job: get a Bangladeshi shop owner to call us, or leave a callback request, within a minute of landing. Today the site reads like a feature catalogue for an international enterprise buyer. The research points to a different shape:

- Lead with the owner's daily problems (stock mismatch, baki/due, cash that does not tally, slow billing), not with architecture.
- Show real product screenshots and short real demo videos instead of invented stats.
- Leave pricing and any free-trial offer out for now (commented out in code, see section 6).
- Two contact paths: call the number (tap to dial), or send a short "Request a demo" form. The form says we will call back soon and that anyone who needs help right away can call. Every request lands in the super-admin panel (already built, see section 6.1). WhatsApp is not staffed during working hours, so it is not offered.
- Remove every claim we cannot prove (see section 2). We have no customers we can name, so the site proves itself with the real product, not quotes.

Recommended direction: a light, calm, high-contrast design with one brand colour, large readable type and real product UI. English only. Detailed below.

**Status (2026-12-16): built** on branch `feat/portfolio-redesign`; see D-146 in `docs/SYSTEM.md`. This is the only redesign document: the independent review's corrections are folded into the sections below and its competitor notes are in section 13.

What was built: all pages in section 6, the design system in section 5 (brand colour changed to teal `#0f766e` to match the real PosBuzz logo), the lead pipeline in 6.1 (phone required, email optional, staff email alert, repeat flag, admin phone link, auto refresh, NEW badge), a 61-second silent tour video, ESLint and typecheck in CI, and retaken manual dashboard pictures. The site reads only Site Settings from the admin app. The unused CMS collections (solutions, features, pricing plans, FAQs, testimonials, demo products) were removed from the backend, the admin app and the admin manual, with a migration that drops their tables.

Still to do before launch: apply the migrations `20270102100000_portfolio_lead_email_optional` and `20270102110000_drop_portfolio_cms_collections` on deploy; check the Sales email in Site Settings; a human review of the copy and a keyboard and zoom pass; measure load on a throttled profile (section 5.5); run the staging test of section 6.1 against the real backend and admin app.

**Owner decisions applied (2026-12-16):** no nameable customers; pricing and trial left out for now; English only, no Bangla mentioned; WhatsApp usually unstaffed.

## 2. What the current site does (audit)

Read from `portfolio/src`:

| Finding | Where | Why it hurts |
| --- | --- | --- |
| Hero stats "0.18s scan", "500+ branches", "99.99% uptime SLA" | `components/HomeClient.tsx` ~L82-96 | Unverifiable. Visitors and search engines discount round numbers with no source. If any is untrue it is also a legal and trust risk. |
| Testimonials with named people, "3.2x faster", "40% less shrinkage" | `lib/constants.ts` `TESTIMONIALS` | Must be real, approved customers or removed. Invented testimonials are the fastest way to lose trust. |
| Prices in USD ($29 / $79 / $199) and a "14-Day Free Trial" button | `lib/constants.ts` `PRICING_PLANS` | Prices are not final and the trial is not confirmed. Hide both until decided. |
| Copy is feature-first and jargon-heavy ("Variant Attribute Matrix", "ESC/POS", "FEFO", "RS232") | `lib/constants.ts` | Shop owners buy outcomes. Jargon belongs on the features page, not in the hero. |
| Dark glassmorphism theme, gradient text, emoji as icons | `globals.css`, `HomeClient.tsx` | Reads as a generic template. Emoji icons look unfinished. Low-contrast grey text on dark hurts readability on cheap phones in sunlight. |
| System font stack only | `globals.css` | Looks default. A proper web font gives a more finished look. |
| Six top-level nav items, contact is a separate page | `Navbar.tsx` | Too many choices before the main action. |
| POS simulator (544 lines) and ROI calculator imported eagerly on the home page; framer-motion installed but unused in `src` | `components/HomeClient.tsx:19`, `package.json` | Extra JS on mobile data. Line count is not a speed measure; measure before and after. |
| ROI calculator uses invented benefits and dollar assumptions, and copy claims offline selling | `components/RoiCalculator.tsx` | Unsupported claims. The consumer manual says the POS does not work offline (`docs/manual/consumer/40-selling.md`). |
| Structured data claims a 4.9 rating from 320 reviews and a search route that does not exist; logo and OG image files are missing; inner pages inherit the home canonical | `components/JsonLd.tsx`, `app/layout.tsx` | Fake review markup breaks search-engine policy and can bring a penalty. Repair before relying on SEO. |
| `llms.txt` / `llms-full.txt` claim offline sales and auto-sync, and list old `.io` contacts | `public/llms*.txt` | False for the product; wrong contact details. |
| Empty CMS collections silently restore the bundled testimonials | `lib/api.ts` ~L169, L200 | Deleting testimonials in the CMS is not enough; the fallback data and behaviour must change too. |
| "Sign In" in the nav points to Contact; the demo modal has no dialog focus, Escape or scroll handling; the mobile menu has no expanded state | `Navbar.tsx`, `DemoModal.tsx` | Accessibility and a wrong link. |

## 3. What research says attracts visitors

Evidence quality varies. Most conversion numbers come from vendor blogs and are directional, so each item is marked.

### 3.1 Clarity in the first screen

- Best-performing SaaS heroes have three parts: a clear headline, one relevant image, one focused call to action ([Veza Digital](https://vezadigital.com/post/best-saas-landing-page-examples)). Agency blog; the review could not open this page, so unverified.
- The page should move a visitor from "is this for me?" to "I'm in" in seconds ([Leadfeeder](https://leadfeeder.com/blog/conversion-optimization/saas-landing-pages-that-convert), page not opened by the review, unverified).
- One goal per page is advice from Landingi, a vendor ([Landingi](https://landingi.com/landing-page/saas-best-practices/)); not a controlled result.
- Speed: a Userpilot roundup cites about 7% fewer conversions per extra second of load ([Userpilot](https://userpilot.com/blog/saas-landing-pages/)). It is a quotation, not a universal effect. A real company experiment: [Rakuten on web.dev](https://web.dev/case-studies/rakuten); its lift does not transfer to us.
- Benchmark: median SaaS landing page converts around 3.8% (Unbounce data as quoted by [Lovable](https://lovable.dev/guides/saas-website-best-practices)). Dataset is from 2024 and mixes conversion types, so it is not a target for callbacks.

### 3.2 What POS buyers weigh

- A survey of 400+ merchants who switched POS: 34% left for missing features, 27% for poor support, 26% for price ([Digital Transactions](https://www.digitaltransactions.net/most-pos-hardware-and-software-providers-compete-for-just-a-sliver-of-retailers/), dated 31 March 2016, so old and not about Bangladesh). Support still ranks close to features, so the site should show how setup and support work.
- Reviewer rubrics are not buyer surveys. Tech.co's current retail rubric weighs software 35%, hardware 25%, usability 15%, support 5% and reputation 5% ([Tech.co](https://tech.co/pos-system/best-pos-systems-for-small-businesses)); it is affiliate-funded.
- Owners worry about total cost (monthly fees plus hardware) and about the system crashing mid-sale ([PNC](https://www.pnc.com/insights/small-business/manage-business-finances/10-must-ask-questions-when-searching-for-a-pos-system.html), US Chamber, page not opened by the review). PNC (2024, a seller) recommends offline capability; ours does not work offline, so do not claim it.

### 3.3 Bangladesh-specific signals

- Local POS vendors compete on due (baki) ledger, bKash/Nagad tracking per channel and NBR VAT invoices ([HisabPlus](https://hisabplus.com/Blog/top-10-pos-software-in-bangladesh)). These are vendor-written pages, so treat rankings as marketing, but the feature list shows what buyers are told to look for.
- Local listings quote entry software around Tk 12,000-15,000 and a full hardware package around Tk 65,000 ([BDStall](https://www.bdstall.com/pos-software/1/)). Useful when pricing is decided later.
- Counter payments are digitising while supplier-side trade still runs largely on cash ([MicroSave, May 2026](https://www.microsave.net/2026/05/14/why-bangladeshs-supply-chains-still-run-on-cash-despite-digitization/)). Supplier due and cash handling are real daily pain points to speak to.

### 3.4 Pricing visibility (for when pricing returns)

Pricing is left out for now. This is kept for the later decision.

- No rigorous head-to-head study exists. Common practitioner advice is a hybrid: show self-serve tiers publicly, keep only enterprise behind a call, and give a starting price ([summary of sources](https://www.insivia.com/expertise/saas-marketing-agency-consultant/guide/saas-website-buyer-experiences/saas-website-conversion-buyer-friction/saas-pricing-page-strategy-how-to-reduce-uncertainty-and-frame-value/)).
- One small A/B test: showing a price table cut leads 8.7% but raised lead-to-opportunity 21.4% ([Pipeline Road](https://pipelineroad.com/agency/blog/saas-pricing-pages)). Single test, no significance stated. Fewer but better leads suits a team that answers every lead personally.
- Usability research reportedly shows people leaving when prices are missing (NN/g, relayed second-hand; check the original before quoting).

### 3.5 Trust and contact path

- Testimonials and case studies are the most cited trust element; placing proof next to the call to action is recommended ([Trustmary](https://trustmary.com/social-proof/trust-signals/), [Flint](https://www.flint.com/blog/landing-page-trust-signal-conversion-statistics)). These are vendor-written and give no lift evidence for a launch with no customers. Do not quote lift figures.
- Click-to-chat is easy to add ([Zoho](https://help.zoho.com/portal/en/kb/zoho-landingpage/builder/elements/element-types/articles/whatsapp-click-to-chat), [Mailchimp](https://mailchimp.com/resources/whatsapp-click-to-chat/)) but only works if someone answers. Ours is usually unstaffed, so a callback request form and a phone number are the contact path. Add WhatsApp later when it is staffed.
- Without nameable customers, trust has to come from the product itself: real screenshots, a real demo video, a clear support promise and plain company details (address, phone, email).

### 3.6 Visual trends, and which to ignore

- Bento grids suit products with several equal-weight benefits; they hurt when one message should dominate ([Pravin Kumar](https://www.pravinkumar.co/blog/bento-grids-b2b-saas-homepage-design-trend-2026)). Use one for the features overview only.
- Structure and readable product UI matter more than type size ([MockFlow](https://mockflow.com/blog/saas-website-design-trends)). The serif and expressive-colour claim was not found on that page, so it is dropped.
- Static screenshots often fail to explain a workflow; interactive demos or short walkthroughs do better ([UX Studio](https://uxstudioteam.com/ux-blog/b2b-saas-design-trends); page not opened by the review).
- Several sources warn against trend-chasing: style should support the product.
- The "67% of top sites use bento" statistic is unverified. Do not use it.

### 3.7 Phone-first and callback requests

- Use a `tel:` link with the international number (`tel:+8801829898981`), and keep the number visible and selectable on desktop ([web.dev click-to-call](https://web.dev/articles/click-to-call), [MDN](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/a#linking_to_telephone_numbers)). The footer number today is plain text.
- Keep the callback form short: name and phone required; shop type optional; no email, shop name or message required. Use `type="tel"`, accept different number formats, explain why each field is asked ([GOV.UK forms](https://www.gov.uk/service-manual/design/form-structure), [phone numbers](https://design-system.service.gov.uk/patterns/phone-numbers/)).
- Confirmation must say what happens next ([GOV.UK](https://design-system.service.gov.uk/patterns/confirmation-pages/)). Do not say "booked" or "scheduled".
- Speed matters: a 2011 US observational study found sub-hour contact linked to about 7x more qualification ([ResearchGate](https://www.researchgate.net/profile/Kristina-Mcelheran/publication/298137032_The_short_life_of_online_sales_leads/links/5771477608ae0b3a3b7d5d49/The-short-life-of-online-sales-leads.pdf)). It is old, US and vendor-affiliated, so it supports "call back quickly" but not a specific minute count.
- Taps are not calls: Google says click-to-call "does not track actual phone calls" ([Google Ads](https://developers.google.com/google-ads/api/docs/conversions/categories)). Log real calls (answered, missed, returned) by hand or with a call log, separately from taps.
- Show opening hours (10am to 8pm) next to the number.

## 4. Positioning and voice

**Who we write for:** the owner or manager of a 1-10 outlet shop in Bangladesh (any retail or food shop: grocery, pharmacy, apparel, electronics, supershop and more). Not an IT buyer.

**Core promise (draft):** "Know your stock, your cash and your baki, from your phone." Alternative to test:

- "Bill faster. Stop stock and cash leaks."

**Voice rules:**

- Plain words, short sentences, second person ("you", "your shop").
- One idea per section. Outcome first, mechanism second.
- Use the words owners use: baki/due, stock, bill, memo, bKash, Nagad, VAT, branch.
- No invented numbers. Every figure has a source: our own measured data, a named customer, or it is removed.
- Replace jargon: "variant matrix" becomes "sizes and colours in one product"; "FEFO expiry" becomes "track batches and get warned before stock expires". (FEFO means first-expiring-first-out, not oldest-received, and the manual documents warnings, not automatic allocation.)
- No absolute promises: not "always correct", "instant", "set up in a day", or "never". Say what the product does and let the screens show it.

## 5. Design system

Keep it small and implement it as CSS variables in `globals.css` (Tailwind 4 `@theme`). Replace the current dark glass look.

### 5.1 Principles

1. Light by default, optional dark later. High contrast, readable outdoors on a phone.
2. One brand colour, used for actions only.
3. Real product UI is the main visual. No stock photos, no emoji icons.
4. Mobile first: design at 390px, then scale to 1280px.
5. Fast: no heavy animation libraries above the fold; target under 2.5s LCP on 4G.

### 5.2 Tokens

| Token | Value | Use |
| --- | --- | --- |
| Brand / action | Keep current emerald family, darken for contrast: `#047857` (hover `#065f46`) | Buttons, links, key highlights. White text on `#047857` passes AA. |
| Ink | `#0f172a` | Headings, body |
| Muted ink | `#475569` | Secondary text (passes AA on white) |
| Surface | `#ffffff`, alt `#f8fafc` | Page and section backgrounds |
| Border | `#e2e8f0` for decoration only; `#64748b` or darker for input and focus outlines | Cards, dividers. `#e2e8f0` is 1.2:1 on white and fails the 3:1 non-text rule, so it cannot be the only thing that marks a field. |
| Accent (rare) | `#4f46e5` | One highlight per page at most |
| Success / warning / error | `#15803d` / `#b45309` / `#b91c1c` | Status in demos only |

Calculated ratios on white / `#f8fafc`: ink 17.9 / 17.1, muted 7.6 / 7.2, brand 5.5 / 5.2, hover 7.7 / 7.3, accent 6.3 / 6.0, success 5.0 / 4.8, warning 5.0 / 4.8, error 6.5 / 6.2. All pass AA (4.5:1) for text. Label status with text, not colour alone. Recheck with a tool before shipping.

### 5.3 Typography

- Inter (variable, self-hosted via `next/font`) for body and UI.
- Scale (px, mobile / desktop): H1 36/56, H2 28/40, H3 20/24, body 17/18, small 14. Weight 700 headings, 400 body. Tracking tight only on H1/H2.
- Maximum line length about 65 characters.

### 5.4 Layout and components

- 12-column grid, 1200px max width, 16px page gutter on phones, 24px from 768px.
- Spacing scale: 4, 8, 12, 16, 24, 32, 48, 80 px. Section padding 64px mobile / 96px desktop.
- Radius: 12px cards, 8px buttons and inputs. No glassmorphism and no gradient text.
- Components to build once and reuse: Button (primary, secondary), Section header, Feature card, Screenshot frame (device or browser chrome), Stat tile (only with sourced numbers), FAQ accordion, Sticky mobile CTA bar ("Call us" with the number, tap to dial, and "Request a demo"), Demo request form. Testimonial and price cards are built later, when there is real content.
- Icons: one set (lucide-react is already installed). No emoji.
- Motion: fade/slide-in under 300ms, respect `prefers-reduced-motion`. Remove framer-motion (installed but unused).

### 5.5 Accessibility and performance

- Keyboard focus rings, 44px touch targets, alt text on every screenshot, proper heading order.
- Images through `next/image`, WebP/AVIF, explicit sizes. Videos lazy-loaded, poster image first, no autoplay with sound.
- Budget: 150 KB compressed JavaScript at first load (framework and third parties included), about 500 KB total first load, LCP at or under 2.5s, INP at or under 200 ms, CLS at or under 0.1 at the 75th percentile ([web.dev vitals](https://web.dev/articles/vitals)). Test on a throttled profile (about 1.6 Mbps, 150 ms latency, 4x CPU slowdown), not on a fast laptop. Load video only on click, with a poster image.
- Cut the ROI calculator (invented assumptions). Move the POS simulator to an optional "Explore the product" page, or drop it; a synthetic receipt is not proof of hardware support.
- No auto-looping hero video: use a still image or poster so it does not compete with the call button.

## 6. Site structure

Reduce the nav to what a buyer needs, with one persistent call to action.

| Page | Purpose | Keep / change |
| --- | --- | --- |
| Home `/` | Explain, prove, convert | Rebuild (section 7) |
| Features `/features` | Detail for evaluators | Keep, regroup by owner problem, rewrite copy |
| Solutions `/solutions/[type]` | One page per shop type | PosBuzz fits any kind of store, so no shop type is ranked first. Launch one general `/solutions` page with a section per shop type, each built from the same documented features (barcode selling, batches and expiry, serial numbers, sizes and colours, dues, split payments). Give a type its own page later only if search or ads justify it. Do not claim industry rules the manual does not document (for example pharmacy dispensing or compliance). |
| Pricing `/pricing` | Left out for now | Commenting out JSX is not enough: the route would still serve. Make `/pricing` return nothing public (remove the page or return not-found), and remove the nav and footer links, home preview, sitemap entry, both `llms` files, pricing offers in JSON-LD, and every trial string including the demo modal. Do not show prices or say "contact for pricing". Restore when prices are final. |
| Hardware `/hardware` | Compatible printers, scanners, scales | Keep, add real photos of tested models. No prices. |
| About / Contact | Trust and reach | Keep `/contact` with the demo request form beside the phone number, email, address and hours (10am to 8pm); contact block in the footer |
| Blog or guides (phase 3) | SEO | Short guides in English |

Nav: Features, Solutions, Hardware, then a primary button "Call us" showing the number and a secondary "Request a demo". Drop About to the footer.

### 6.1 Demo requests and the super-admin panel

The path exists end to end, but it needs more than two small changes.

What exists (verified by reading code): the contact form (`ContactClient.tsx`, type `CONTACT`) and the demo modal (`DemoModal.tsx`, type `DEMO`) post to `portfolio/src/app/api/leads/route.ts`, which forwards server-side to `POST /api/v1/public/portfolio/leads` (`backend/src/portfolio/`). The backend saves the lead, drops honeypot submissions silently, and limits requests to 10 per hour. The super-admin app lists them under "Portfolio Site", Leads tab (`admin/src/pages/portfolio/_Leads.tsx`): search, status (`NEW`, `CONTACTED`, `QUALIFIED`, `WON`, `LOST`), notes, delete, stats.

Work needed (each needs impact analysis before editing, per `CLAUDE.md`):

| Gap | Why it matters | Change |
| --- | --- | --- |
| Email is required (`CreatePortfolioLeadDto`) and the database column is not nullable | Owners phone; many will not type an email | Make phone required and email optional: DTO, a Prisma migration (`email String` becomes optional), null-safe `.trim()` in the service, shared types in the portfolio and admin apps, admin rendering of an empty email. Validate and normalise the phone server-side (Bangladesh formats). Add backend tests with new IDs. |
| Two form types | Staff filter by type | Send every redesigned request as `DEMO`. |
| No alert on a new lead; the admin list has no polling and a one-hour cache can hide arrivals | A callback promise fails if nobody opens the tab | Notify staff after the lead is saved (email through the existing sender, or SMS). Saving must not fail if the alert fails: retry the alert, keep the lead. Add a "NEW" badge to the sidebar item, refresh the list periodically, and colour leads older than the promised callback time. Show query errors instead of an empty list. |
| Phone is plain text in the admin drawer; search ignores phone | Staff call back | Render phone as a `tel:` link in the list, show received time and shop type, include phone in search. |
| Spam and duplicates | A public form attracts junk | A 10-per-hour throttle already exists. The portfolio proxy forwards no visitor IP, so the guard may count every visitor under one address: forward the client IP and check the deployed behaviour. Make retries idempotent and flag repeat requests from the same phone rather than silently dropping them. |
| Errors and messages | Visitors need to know what happened | The proxy turns backend 400 and 429 into a generic 502. Pass useful errors through, keep the typed fields, and offer the call button. Contact copy today promises an email within two hours and the modal says "scheduled": replace both with: "Request received. Thank you. We will call you back soon. Need help right away? Call [number]." (number is a tap-to-dial link). Count a success only after the lead is saved. |

Existing backend tests cover create, list, update and stats (`backend/test/integration/service-leads.int-spec.ts`), not the browser-to-admin flow. Test by hand on staging before launch: submit with no email, see one row in the staging admin, change its status, receive the alert. Also try an invalid phone, the honeypot, a retry, hitting the limit, and a failing alert.

## 7. Home page: section by section

Order matters. Each section answers one question a visitor has, in order.

1. **Hero.** Headline (outcome), one sentence of support, two buttons: "Call us" (tap to dial on phones) and "Request a demo", plus a text link "Watch the 60-second tour". Right or below: a real screenshot of the POS screen (still image, not an auto-looping clip). Show the number and hours (10am to 8pm) here. No customer-count line until we have a true number.
2. **Pain strip.** Four short problems in the owner's words: "Stock does not match the shelf", "Baki lost in notebooks", "Cash short at closing", "Staff slow at the counter". Each links to the feature that fixes it.
3. **How it works.** Three steps: add your products, bill with barcode or touch, see sales and stock reports. Each with a real screenshot. State what setup and data import we actually help with once confirmed.
4. **Feature highlights (bento grid).** Six tiles: fast billing, stock and expiry, baki and supplier due, bKash/Nagad/card split payments, multi-branch, online store. One line each, link to detail.
5. **Product tour.** A silent 61-second captioned video (`public/tour.mp4`, click to play, no autoplay) made from the demo-shop screenshots in the manual.
6. **Shop types.** One strip of shop types (grocery, pharmacy, apparel, electronics, supershop, restaurant and more), each linking to its section on the solutions page, with no type ranked above another.
7. **Proof from the product.** No customer quotes. Show real screens, a short list of what the product does that is checkable (for example supported payment methods, printers, scales).
8. **Support and setup.** What help we give at setup, data import, training, and how to reach us. State the hours (10am to 8pm) and say we call back soon, with no promised time (support is the second reason shops switch, so this block matters). The POS does not work offline, so say that plainly and do not claim offline selling.
9. **FAQ.** Six questions: hardware needed, internet loss (the POS needs an internet connection; say so plainly), data safety, VAT invoice (we print the VAT number you enter; do not claim NBR approval), moving from Excel or another POS, staff training. No price, trial or demo questions for now.
10. **Final call to action.** The demo form (name, phone, shop type) beside the phone number. Form note, in a professional tone: "We will call you back soon. Need help right away? Call us on [number]."
11. **Footer.** Contact (tap-to-dial number), address, links, legal. Publish only verified company facts: address, privacy policy and terms (peer sites publish these, e.g. [HisabPlus privacy](https://hisabplus.com/privacypolicy)), data hosting facts (see `docs/SYSTEM.md`), and retention, export and deletion statements once the owner confirms them. Do not mention a trade licence, BIN or NBR certification unless it is real and documented.

Section order is a draft. Merge repeated proof sections and move setup and support earlier if the page feels long.

Sticky bottom bar on phones: "Call us" and "Request a demo". Check it does not cover content or form fields at 320 and 390px.

## 8. Content to write

### 8.1 Copy inventory

- Home: headline, subhead, 4 pain lines, 3 steps, 6 tile blurbs, support block, 7 FAQs.
- Solutions: per shop type, a problem list, three workflows with screenshots, hardware suggestion. No customer story and no hardware prices.
- Features: group by problem (Sell, Stock, Money, Grow, Control), 2 lines each, link to a short help article from `docs/manual`.
- Later, when real customers agree: case studies with one number each customer confirmed.

### 8.2 Headline candidates to A/B test

1. "Run your shop from your phone. Stock, cash and baki, always correct."
2. "The POS that keeps your stock and cash honest."

### 8.3 Claims policy

- No stat or testimonial goes live without a source we can show.
- Replace "99.99% uptime SLA" with the real measured uptime and a link to a status page, or remove it.
- Replace "0.18s scan" with a claim we have measured, or plain "barcode billing". Remove "always correct", "instant" and "set up in a day" style promises.
- Remove the current named testimonials and the "Testimonials" section (we have no real customers to name). Remove any customer or metric claims in solution pages, for example "3.2x Faster".
- Remove "14-day free trial" and every price until the owner decides.

### 8.4 Search and AI discovery

- Keep `llms.txt`, JSON-LD and the FAQ markup, but repair them first: remove the fake 4.9 / 320 rating and the nonexistent search route, add real logo and OG image files, give each inner page its own canonical, remove false offline claims and old `.io` contacts. Structured data must match visible content ([Google policy](https://developers.google.com/search/docs/appearance/structured-data/sd-policies)).
- Deleting testimonials means changing the bundled fallback and the empty-collection behaviour in `lib/api.ts` too, and emptying them in the CMS.
- Target phrases: "POS software Bangladesh", "POS software for shops Bangladesh", "pharmacy POS Bangladesh", "supershop POS", "bKash POS".
- One landing page per shop type is the main SEO lever.

## 9. Conversion and measurement

- Primary conversions: demo form submitted, and tap on a phone number (track every call button). Secondary: video play, email click. Track each as a separate event. Taps are not calls and typed numbers bypass taps, so also log real calls (answered, missed, returned) by hand, and ask every caller where they heard of us. Form submissions are counted in the super-admin lead stats.
- Use privacy-friendly analytics (Plausible or PostHog) and record scroll depth, CTA clicks, video plays.
- No A/B tests at launch: traffic is unknown and a before/after comparison is confounded by campaigns. Use a few usability sessions with real shop owners and watch calls and requests. Test headlines later when traffic can support it.
- Take a baseline of the current site (sessions, calls, requests) before launch, knowing it is only a rough comparison.

## 10. Rollout

| Phase | Work | Output |
| --- | --- | --- |
| 0. Facts (week 1) | Staff record screenshots and a 90-second English demo from a synthetic demo shop; confirm the feature list against the manual | Content pack |
| 1. Foundation (week 2) | Tokens, fonts, base components, nav and footer, performance budget | New design system in `portfolio/` |
| 2. Core pages (weeks 3-4) | Home, Contact page with demo form, sticky call and demo bar, lead pipeline changes (6.1), analytics; comment out Pricing | Staging at posbuzz.cloud |
| 3. Depth (weeks 5-6) | Solution pages, Features regroup, Hardware photos | Full site on staging |
| 4. Launch and learn | PR `staging` to `main`, watch calls and requests, usability sessions | Production |

Six weeks depends on content and implementation, so launch the core pages plus the general solutions page, and add the rest after. Launch gates: checked at 320, 390 and 1280px, keyboard and zoom, captions on video, calls and links work without JavaScript, metadata and legal pages present, and every removal in section 8.3 confirmed. Staging is `portfolio.posbuzz.cloud`.

Follow the repo flow: branch from `staging`, PR into `staging`, then `staging` to `main`. Per `CLAUDE.md`, UI work needs desktop (~1280px) and phone (~390px) screenshots checked before it is called done.

## 11. Decisions

Decided by the owner (2026-12-16):

- No customers can be named: no testimonials, case studies or customer counts.
- Contact paths are a phone call and a demo request form. Requests must show up in the super-admin panel; the form promises a callback and offers an immediate call as the professional alternative.
- Pricing and the free trial are left out for now. Comment out the pricing section; do not show prices or say "contact for pricing".
- English only; Bangla is not part of this redesign.
- WhatsApp is usually not staffed, so it is not offered.
- Anyone on the team can answer calls and call back; staffing is not a plan item.

Still open:

Nothing. Decided: the product fits any store type, so the site makes no first, second or third choice among shop types.

Also decided (2026-12-16):

- Staff record the demo video and screenshots, using a synthetic demo shop only. No real customer data appears anywhere.
- Opening hours are 10am to 8pm; show them next to the number. The site promises no callback time, only "we will call you back soon".
- What the site may claim: only features described in `docs/manual/consumer`. Setup, import and training are described in general terms ("we help you get started") with no promised scope or turnaround. Company facts on the site are limited to what already exists: address, phone, email, privacy policy and terms. No claims about hosting location, data retention, certifications, trade licence or NBR approval.

## 12. Sources

Opened pages were not fetched in full; these come from search results and are marked directional where the source is a vendor blog.

- [Veza Digital: SaaS landing page examples](https://vezadigital.com/post/best-saas-landing-page-examples)
- [Leadfeeder: SaaS landing pages that convert](https://leadfeeder.com/blog/conversion-optimization/saas-landing-pages-that-convert)
- [Landingi: SaaS best practices](https://landingi.com/landing-page/saas-best-practices/)
- [Userpilot: SaaS landing pages](https://userpilot.com/blog/saas-landing-pages/)
- [Lovable: SaaS website best practices](https://lovable.dev/guides/saas-website-best-practices)
- [Digital Transactions: POS providers and retailers](https://www.digitaltransactions.net/most-pos-hardware-and-software-providers-compete-for-just-a-sliver-of-retailers/)
- [Tech.co: best POS systems for small businesses](https://tech.co/pos-system/best-pos-systems-for-small-businesses)
- [PNC: 10 questions when choosing a POS](https://www.pnc.com/insights/small-business/manage-business-finances/10-must-ask-questions-when-searching-for-a-pos-system.html)
- [US Chamber: POS systems for small businesses](https://uschamber.com/co/run/technology/pos-systems-for-small-businesses)
- [HisabPlus: top POS software in Bangladesh](https://hisabplus.com/Blog/top-10-pos-software-in-bangladesh)
- [BDStall: POS software price in Bangladesh](https://www.bdstall.com/pos-software/1/)
- [MicroSave: Bangladesh supply chains still run on cash](https://www.microsave.net/2026/05/14/why-bangladeshs-supply-chains-still-run-on-cash-despite-digitization/)
- [Insivia: SaaS pricing page strategy](https://www.insivia.com/expertise/saas-marketing-agency-consultant/guide/saas-website-buyer-experiences/saas-website-conversion-buyer-friction/saas-pricing-page-strategy-how-to-reduce-uncertainty-and-frame-value/)
- [Pipeline Road: SaaS pricing pages](https://pipelineroad.com/agency/blog/saas-pricing-pages)
- [Trustmary: trust signals](https://trustmary.com/social-proof/trust-signals/)
- [Flint: trust signal statistics](https://www.flint.com/blog/landing-page-trust-signal-conversion-statistics)
- [Zoho: WhatsApp click to chat](https://help.zoho.com/portal/en/kb/zoho-landingpage/builder/elements/element-types/articles/whatsapp-click-to-chat)
- [Mailchimp: WhatsApp click to chat](https://mailchimp.com/resources/whatsapp-click-to-chat/)
- [Pravin Kumar: bento grids in B2B SaaS](https://www.pravinkumar.co/blog/bento-grids-b2b-saas-homepage-design-trend-2026)
- [MockFlow: SaaS website design trends](https://mockflow.com/blog/saas-website-design-trends)
- [UX Studio: B2B SaaS design trends](https://uxstudioteam.com/ux-blog/b2b-saas-design-trends)

## 13. Competitor notes

Observed home-page copy and structure from the independent review (not verified product claims; offer details left out under the owner's scope).

| Site | Hero and action | Copy | Avoid |
| --- | --- | --- | --- |
| [HisabPlus](https://hisabplus.com/) | "One Platform to Run Your Entire Business"; Get Demo | Local workflows, company and policy detail | Sprawling navigation, unsubstantiated superlatives |
| [HishabPati](https://www.hishabpati.com/) | Sales, dues, stock and reports in one app; starts registration | Concrete stock and ledger screens, notebook comparison | Its offline promise (ours is online only) |
| [Vyapar](https://vyaparapp.in/) | "Best GST Billing Software for Small Businesses in India"; Download | Clear audience and workflow | India's tax terms, long repetitive feature copy |
| [Zoho POS](https://www.zoho.com/en-in/pos/) | Task-led question headline; signup, demo secondary | Task-led sections, explicit industry separation | Broad payment-integration promises |
| [Loyverse](https://loyverse.com/) | "Free POS system that powers your whole business"; Start for free | Recognisable product and hardware imagery, plain task labels | An offer-led hero |
| [Square](https://squareup.com/us/en) | Abstract brand headline; Get started | Concrete hardware presentation | Abstract headline, vast navigation |
| [Toast](https://pos.toasttab.com/) | "Built For Busy"; Get a Free Demo | Workflow positioning, visible phone | Implying a request books an appointment |
| [Lightspeed](https://www.lightspeedhq.com/pos/retail/) | "Retail POS system & payments"; See how it works | Clear category and inventory sections | Generic scaling language, borrowed global proof |

Khatabook could not be read, so it is not assessed. Peer sites publish an address, privacy policy and terms ([HisabPlus privacy](https://hisabplus.com/privacypolicy), [terms](https://hisabplus.com/termsofuse)); this is common practice, not a legal requirement. No evidence was found on which channel Bangladeshi shop owners use to choose a POS, so ask every caller where they heard of PosBuzz.
