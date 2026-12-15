import { screen, waitFor, within } from "@testing-library/react";
import { http } from "msw";
import { describe, expect, it } from "vitest";
import { endpoints } from "../../../api/endpoints";
import { API, fail, ok } from "../../../test/msw/api";
import { captureRequests } from "../../../test/msw/capture";
import { server } from "../../../test/msw/server";
import { renderWithProviders } from "../../../test/render";
import type { StoreDomain, StoreDomains } from "../../../types/store.types";
import { storefrontOrigin } from "../../../utils/storefront-url";
import PreviewButton from "../preview-button";
import Seo, { verificationCode } from "../seo";
import Settings from "../settings";

const ALL = [
  "online_store.view",
  "online_store.settings",
  "online_store.seo",
  "online_store.storefront.edit",
];
const get = (path: string, body: unknown) =>
  server.use(http.get(`${API}${path}`, () => ok(body as never)));

const domain = (over: Partial<StoreDomain> = {}): StoreDomain => ({
  id: 2,
  hostname: "www.rupkotha.com",
  kind: "CUSTOM",
  is_primary: false,
  status: "WAITING_DNS",
  status_text: "Waiting for DNS",
  suspended: false,
  reason: null,
  last_checked_at: null,
  went_live_at: null,
  instructions: {
    records: [
      {
        purpose: "Sends visitors to your PosBuzz website",
        type: "CNAME",
        name: "www.rupkotha.com",
        value: "customers.posbuzz.com",
      },
    ],
    steps: ["Sign in where you bought your domain."],
    note: null,
  },
  ...over,
});
const free = domain({
  id: 1,
  hostname: "shop.localhost",
  kind: "SUBDOMAIN",
  is_primary: true,
  status: "LIVE",
  status_text: "Live",
  instructions: null,
});
const domains = (over: Partial<StoreDomains> = {}): StoreDomains => ({
  cname_target: "customers.posbuzz.com",
  available: true,
  plan_allows: true,
  limit: 1,
  can_add: true,
  domains: [free],
  ...over,
});
const settings = {
  store: { id: 1, status: "LIVE" },
  online_branch: null,
  branches: [],
  domains: [],
  delivery: null,
  payment_methods: [],
};
const DOMAINS_FEATURE = {
  key: "online_store.custom_domains",
  label: "Custom domains",
  limit: 1,
};
const openDomainTab = (permissions = ALL) => {
  get(endpoints.features, { features: [DOMAINS_FEATURE] });
  return renderWithProviders(<Settings />, {
    route: "/online-store/settings?tab=domain",
    permissions,
  });
};
const card = async (hostname: string) =>
  within(await screen.findByTestId(`domain-${hostname}`));

describe("Online Store domain tab", () => {
  it("[CO-OS-070] connects an address and shows its state in plain words with the records to add", async () => {
    get(endpoints.storeSettings, settings);
    get(endpoints.storeDomains, domains());
    const sent = captureRequests(
      "post",
      endpoints.storeDomains,
      domains({ can_add: false, domains: [free, domain()] }),
    );
    const { user } = openDomainTab();
    const input = await screen.findByLabelText("Your website address");
    expect(screen.getByRole("button", { name: "Connect" })).toBeDisabled();
    await user.type(input, "  www.rupkotha.com  ");
    await user.click(screen.getByRole("button", { name: "Connect" }));
    await waitFor(() => expect(sent.calls).toHaveLength(1));
    expect(sent.calls[0].body).toEqual({ hostname: "www.rupkotha.com" });
    const added = await card("www.rupkotha.com");
    expect(added.getByText("Waiting for DNS")).toBeInTheDocument();
    expect(added.getByText(/cannot see your DNS records yet/)).toBeVisible();
    expect(added.getByText("customers.posbuzz.com")).toBeInTheDocument();
    expect(
      added.queryByRole("button", { name: "Make main address" }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByText(/Your plan allows 1 custom domain\. Remove one/),
    ).toBeInTheDocument();
  });

  it("[CO-OS-081] while the address is Checking, all three records are listed and the message asks for the certificate record too", async () => {
    get(endpoints.storeSettings, settings);
    const checking = domain({
      status: "CHECKING",
      status_text: "Checking",
      instructions: {
        records: [
          {
            purpose: "Sends visitors to your PosBuzz website",
            type: "CNAME",
            name: "www.rupkotha.com",
            value: "customers.posbuzz.com",
          },
          {
            purpose: "Shows that the domain is yours",
            type: "TXT",
            name: "_cf-custom-hostname.www.rupkotha.com",
            value: "ownership-value",
          },
          {
            purpose: "Lets us make the security (https) certificate",
            type: "TXT",
            name: "_acme-challenge.www.rupkotha.com",
            value: "certificate-value",
          },
        ],
        steps: ["Sign in where you bought your domain."],
        note: null,
      },
    });
    get(endpoints.storeDomains, domains({ domains: [free, checking] }));
    openDomainTab();
    const shown = await card("www.rupkotha.com");
    expect(shown.getByText("Checking")).toBeInTheDocument();
    expect(shown.getByText(/including the certificate record/)).toBeVisible();
    expect(shown.queryByText(/Your records are found/)).not.toBeInTheDocument();
    expect(shown.getByText("customers.posbuzz.com")).toBeInTheDocument();
    expect(shown.getByText("ownership-value")).toBeInTheDocument();
    expect(shown.getByText("certificate-value")).toBeInTheDocument();
  });

  it("[CO-OS-071] checks and makes main an address, and shows a refusal in the server's words", async () => {
    get(endpoints.storeSettings, settings);
    get(
      endpoints.storeDomains,
      domains({
        can_add: false,
        domains: [
          free,
          domain({ status: "LIVE", status_text: "Live", instructions: null }),
        ],
      }),
    );
    server.use(
      http.post(`${API}${endpoints.storeDomainCheck(2)}`, () =>
        fail(503, "We could not reach the domain service."),
      ),
    );
    const primary = captureRequests(
      "put",
      endpoints.storeDomainPrimary(2),
      domains(),
    );
    const { user } = openDomainTab();
    const live = await card("www.rupkotha.com");
    await user.click(live.getByRole("button", { name: "Check now" }));
    expect(
      await screen.findByText("We could not reach the domain service."),
    ).toBeInTheDocument();
    await user.click(live.getByRole("button", { name: "Make main address" }));
    await waitFor(() => expect(primary.calls).toHaveLength(1));
  });

  it("[CO-OS-072] asks before removing, and removing sends the delete for that address", async () => {
    get(endpoints.storeSettings, settings);
    get(
      endpoints.storeDomains,
      domains({
        domains: [
          free,
          domain({
            status: "NEEDS_ATTENTION",
            status_text: "Needs attention",
            reason: "Cloudflare refused this address.",
          }),
        ],
      }),
    );
    const removed = captureRequests(
      "delete",
      endpoints.storeDomain(2),
      domains(),
    );
    const { user } = openDomainTab();
    const broken = await card("www.rupkotha.com");
    expect(broken.getByText("Needs attention")).toBeInTheDocument();
    expect(
      broken.getByText("Cloudflare refused this address."),
    ).toBeInTheDocument();
    await user.click(broken.getByRole("button", { name: "Remove" }));
    expect(removed.calls).toHaveLength(0);
    const confirm = await screen.findByRole("tooltip");
    await user.click(within(confirm).getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(removed.calls).toHaveLength(1));
    await waitFor(() =>
      expect(
        screen.queryByTestId("domain-www.rupkotha.com"),
      ).not.toBeInTheDocument(),
    );
  });

  it("[CO-OS-073] without the plan feature or the settings permission there is nothing to change", async () => {
    get(endpoints.storeSettings, settings);
    get(
      endpoints.storeDomains,
      domains({ plan_allows: false, can_add: false, limit: 0 }),
    );
    openDomainTab();
    expect(
      await screen.findByText("Your plan doesn't include custom domains."),
    ).toBeInTheDocument();
    expect(
      screen.queryByLabelText("Your website address"),
    ).not.toBeInTheDocument();
  });

  it("[CO-OS-074] someone who may only view sees the addresses without buttons", async () => {
    get(endpoints.storeSettings, settings);
    get(endpoints.storeDomains, domains({ domains: [free, domain()] }));
    openDomainTab(["online_store.view"]);
    const added = await card("www.rupkotha.com");
    expect(added.queryAllByRole("button", { name: /Check|Remove/ })).toEqual(
      [],
    );
    expect(
      screen.queryByLabelText("Your website address"),
    ).not.toBeInTheDocument();
  });
});

describe("Online Store domain tab is off by default (D-136)", () => {
  it("[CO-OS-079] without the custom domains feature there is no Domain tab, and ?tab=domain shows the Store tab and asks for no addresses", async () => {
    get(endpoints.storeSettings, settings);
    let asked = 0;
    server.use(
      http.get(`${API}${endpoints.storeDomains}`, () => {
        asked += 1;
        return ok(domains() as never);
      }),
    );
    get(endpoints.features, { features: [] });
    renderWithProviders(<Settings />, {
      route: "/online-store/settings?tab=domain",
      permissions: ALL,
    });
    expect(await screen.findByRole("tab", { name: "Store" })).toBeVisible();
    expect(screen.queryByRole("tab", { name: "Domain" })).toBeNull();
    expect(screen.queryByLabelText("Your website address")).toBeNull();
    await new Promise((r) => setTimeout(r, 200));
    expect(asked).toBe(0);
  });

  it("[CO-OS-080] with the feature the Domain tab is there", async () => {
    get(endpoints.storeSettings, settings);
    get(endpoints.storeDomains, domains());
    get(endpoints.features, { features: [DOMAINS_FEATURE] });
    renderWithProviders(<Settings />, {
      route: "/online-store/settings",
      permissions: ALL,
    });
    expect(await screen.findByRole("tab", { name: "Domain" })).toBeVisible();
  });
});

const seo = (over = {}) => ({
  allow_search_engines: true,
  search_console_token: null,
  local_business_markup: false,
  store_status: "LIVE",
  site_host: "www.rupkotha.com",
  has_preview_link: false,
  preview_link_created_at: null,
  ...over,
});

describe("Online Store SEO & Google", () => {
  it("[CO-OS-075] switches search engines off and saves only the code from a pasted tag", async () => {
    get(endpoints.storeSeo, seo());
    const sent = captureRequests("patch", endpoints.storeSeo, () =>
      ok(seo({ allow_search_engines: false }) as never),
    );
    const { user } = renderWithProviders(<Seo />, { permissions: ALL });
    await user.click(
      await screen.findByRole("switch", {
        name: "Let Google find my website",
      }),
    );
    await waitFor(() => expect(sent.calls).toHaveLength(1));
    expect(sent.calls[0].body).toEqual({ allow_search_engines: false });
    expect(
      await screen.findByText(/Search engines are asked not to show/),
    ).toBeInTheDocument();
    await user.type(
      screen.getByLabelText("Search Console verification code"),
      '<meta name="google-site-verification" content="abc123DEF_-xyz" />',
    );
    await user.click(screen.getByRole("button", { name: "Save code" }));
    await waitFor(() => expect(sent.calls).toHaveLength(2));
    expect(sent.calls[1].body).toEqual({
      search_console_token: "abc123DEF_-xyz",
    });
    expect(
      screen.getByText("https://www.rupkotha.com/sitemap.xml"),
    ).toBeInTheDocument();
  });

  it("[CO-OS-076] is read-only without the SEO permission and says when the site is not published", async () => {
    get(endpoints.storeSeo, seo({ store_status: "DRAFT" }));
    renderWithProviders(<Seo />, { permissions: ["online_store.view"] });
    expect(
      await screen.findByRole("switch", { name: "Let Google find my website" }),
    ).toBeDisabled();
    expect(screen.getByText(/Google cannot see it yet/)).toBeInTheDocument();
    expect(
      screen.getByLabelText("Search Console verification code"),
    ).toBeDisabled();
  });

  it("[CO-OS-077] reads the code from a whole tag or takes it as typed; builds the site's address", () => {
    expect(verificationCode(" abc ")).toBe("abc");
    expect(verificationCode("<meta content='x1' name='g'>")).toBe("x1");
    expect(storefrontOrigin("www.a.com")).toBe("https://www.a.com");
    expect(storefrontOrigin("shop.localhost", "4100")).toBe(
      "http://shop.localhost:4100",
    );
  });
});

describe("Online Store preview", () => {
  it("[CO-OS-078] saves unsaved edits first, shows the link once and can switch it off", async () => {
    const order: string[] = [];
    captureRequests("post", endpoints.storePreviewLink, () => {
      order.push("link");
      return ok({ token: "t".repeat(43), host: "shop.localhost" } as never);
    });
    const revoked = captureRequests(
      "delete",
      endpoints.storePreviewLink,
      seo(),
    );
    const { user } = renderWithProviders(
      <PreviewButton
        beforeCreate={async () => {
          order.push("save");
        }}
      />,
    );
    await user.click(screen.getByRole("button", { name: "Preview" }));
    const open = await screen.findByRole("link", { name: "Open preview" });
    expect(order).toEqual(["save", "link"]);
    expect(open).toHaveAttribute(
      "href",
      `http://shop.localhost:3003/?preview=${"t".repeat(43)}`,
    );
    await user.click(
      screen.getByRole("button", { name: "Switch off this link" }),
    );
    await waitFor(() => expect(revoked.calls).toHaveLength(1));
  });
});
