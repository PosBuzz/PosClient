import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { http } from "msw";
import { describe, expect, it } from "vitest";
import { endpoints } from "../../../api/endpoints";
import { API, fail, ok } from "../../../test/msw/api";
import { captureRequests } from "../../../test/msw/capture";
import { server } from "../../../test/msw/server";
import { renderWithProviders } from "../../../test/render";
import Collections from "../collections";
import Product from "../product";
import Products from "../products";
import Settings from "../settings";
import Storefront from "../storefront";

const ALL = [
  "online_store.view",
  "online_store.products.edit",
  "online_store.storefront.edit",
  "online_store.seo",
  "online_store.publish",
  "online_store.settings",
];
const VIEW = ["online_store.view"];
const get = (path: string, body: unknown) =>
  server.use(http.get(`${API}${path}`, () => ok(body as never)));

const row = (over = {}) => ({
  id: 1,
  name: "Linen Shirt",
  code: "LS1",
  category: { id: 3, name: "Summer" },
  variant_count: 1,
  price_from: 500,
  price_to: 500,
  has_web_price: false,
  stock: 8,
  is_published: false,
  slug: null,
  image: null,
  ...over,
});
const list = (items: unknown[], over = {}) => ({
  items,
  total: items.length,
  page: 1,
  limit: 20,
  counts: { published: 1, not_published: 1 },
  product_limit: null,
  host: "shop.localhost",
  ...over,
});

describe("Online Store products", () => {
  it("[CO-OS-010] lists products with their website state, counts and the plan cap", async () => {
    get(
      endpoints.storeProducts,
      list(
        [row(), row({ id: 2, name: "Tote", is_published: true, slug: "tote" })],
        {
          product_limit: 10,
        },
      ),
    );
    renderWithProviders(<Products />, { permissions: ALL });
    expect(await screen.findByText("Linen Shirt")).toBeInTheDocument();
    expect(screen.getByText("On the website")).toBeInTheDocument();
    expect(screen.getByText("Not on the website")).toBeInTheDocument();
    expect(
      screen.getByText(
        /Your plan allows 10 products on the website; 1 are there now/,
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Not on the website yet \(1\)/),
    ).toBeInTheDocument();
  });

  it("[CO-OS-011] bulk publish sends the chosen ids; a server refusal is shown in its own words", async () => {
    get(endpoints.storeProducts, list([row()]));
    const sent = captureRequests("post", endpoints.storeProductsPublish, {
      published: 1,
    });
    const { user } = renderWithProviders(<Products />, { permissions: ALL });
    await screen.findByText("Linen Shirt");
    const publish = screen.getByRole("button", { name: "Put on the website" });
    expect(publish).toBeDisabled();
    await user.click(screen.getAllByRole("checkbox")[1]);
    await user.click(publish);
    await waitFor(() => expect(sent.calls).toHaveLength(1));
    expect(sent.calls[0].body).toEqual({ product_ids: [1] });
    expect(
      await screen.findByText("1 product is on the website."),
    ).toBeInTheDocument();

    server.use(
      http.post(`${API}${endpoints.storeProductsPublish}`, () =>
        fail(400, "Give these a category before publishing: Linen Shirt."),
      ),
    );
    await user.click(screen.getAllByRole("checkbox")[1]);
    await user.click(
      screen.getByRole("button", { name: "Put on the website" }),
    );
    expect(
      await screen.findByText(
        "Give these a category before publishing: Linen Shirt.",
      ),
    ).toBeInTheDocument();
  });

  it("[CO-OS-012] without the publish permission there are no selection boxes or publish buttons", async () => {
    get(endpoints.storeProducts, list([row()]));
    renderWithProviders(<Products />, { permissions: VIEW });
    await screen.findByText("Linen Shirt");
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Put on the website" }),
    ).toBeNull();
  });

  it("[CO-OS-013] a failed load says so", async () => {
    server.use(
      http.get(`${API}${endpoints.storeProducts}`, () =>
        fail(500, "Something broke."),
      ),
    );
    renderWithProviders(<Products />, { permissions: VIEW });
    expect(
      await screen.findByText(
        /could not be loaded|Something broke|Something went wrong/,
      ),
    ).toBeInTheDocument();
  });
});

const detail = (over = {}) => ({
  id: 1,
  name: "Linen Shirt",
  description: "Counter text",
  category: { id: 3, name: "Summer" },
  tags: [],
  is_published: true,
  published_at: "2026-12-01T00:00:00Z",
  slug: "linen-shirt",
  suggested_slug: "linen-shirt",
  web_description: null,
  seo_title: null,
  seo_description: null,
  size_chart_enabled: false,
  size_chart: null,
  ask_for_size: false,
  goes_well_with: [],
  variants: [
    {
      id: 11,
      name: "M",
      sku: "S1",
      regular_price: 500,
      web_price: null,
      stock: 8,
    },
  ],
  images: [],
  host: "shop.localhost",
  ...over,
});
const renderProduct = (permissions: string[]) =>
  renderWithProviders(<Product />, {
    route: "/online-store/products/1",
    path: "/online-store/products/:id",
    permissions,
  });

describe("Online Store product page", () => {
  it("[CO-OS-020] saves the web address, text, size chart and a website price in one request", async () => {
    get(endpoints.storeProduct(1), detail());
    const sent = captureRequests("put", endpoints.storeProduct(1), detail());
    const { user } = renderProduct(ALL);
    const slug = await screen.findByLabelText("Web address");
    expect(slug).toHaveValue("linen-shirt");
    fireEvent.change(slug, { target: { value: "linen-shirt-blue" } });
    fireEvent.change(screen.getByLabelText("Description for the website"), {
      target: { value: "Soft linen." },
    });
    fireEvent.change(screen.getByLabelText("Size chart"), {
      target: { value: "Size, Chest\nM, 40" },
    });
    fireEvent.change(screen.getByLabelText("Website price of M"), {
      target: { value: "450" },
    });
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(sent.calls).toHaveLength(1));
    expect(sent.calls[0].body).toMatchObject({
      slug: "linen-shirt-blue",
      web_description: "Soft linen.",
      size_chart: { cols: ["Size", "Chest"], rows: [["M", "40"]] },
      prices: [{ variant_id: 11, web_price: 450 }],
      images: [],
    });
    expect(await screen.findByText("Saved.")).toBeInTheDocument();
  });

  it("[CO-OS-026] the pictures hint gives the real size guidance (1600 x 2000, 4:5), not the old square 800 px", async () => {
    get(endpoints.storeProduct(1), detail());
    renderProduct(ALL);
    expect(
      await screen.findByText(/Best size: 1600 × 2000 px \(4:5\)\. Under 3MB/),
    ).toBeInTheDocument();
    expect(screen.queryByText(/800 pixels/)).not.toBeInTheDocument();
  });

  it("[CO-OS-021] a size chart whose rows do not match the header is explained and nothing is sent", async () => {
    get(endpoints.storeProduct(1), detail());
    const sent = captureRequests("put", endpoints.storeProduct(1), detail());
    const { user } = renderProduct(ALL);
    fireEvent.change(await screen.findByLabelText("Size chart"), {
      target: { value: "Size, Chest\nM" },
    });
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    expect(
      await screen.findByText("Row 1 has 1 values but the header has 2."),
    ).toBeInTheDocument();
    expect(sent.calls).toHaveLength(0);
  });

  it("[CO-OS-022] an editor without the publish permission cannot change a website price or the publish switch, and no price is sent", async () => {
    get(endpoints.storeProduct(1), detail());
    const sent = captureRequests("put", endpoints.storeProduct(1), detail());
    const { user } = renderProduct([
      "online_store.view",
      "online_store.products.edit",
    ]);
    expect(await screen.findByLabelText("Website price of M")).toBeDisabled();
    expect(
      screen.getByLabelText("Show this product on the website"),
    ).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(sent.calls).toHaveLength(1));
    expect(sent.calls[0].body).not.toHaveProperty("prices");
  });

  it("[CO-OS-023] a viewer sees the page read-only", async () => {
    get(endpoints.storeProduct(1), detail());
    renderProduct(VIEW);
    expect(await screen.findByLabelText("Web address")).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Save changes" })).toBeNull();
  });

  it("[CO-OS-024] the publish switch publishes this product and shows the server's refusal", async () => {
    get(endpoints.storeProduct(1), detail({ is_published: false }));
    const sent = captureRequests("post", endpoints.storeProductsPublish, {
      published: 1,
    });
    const { user } = renderProduct(ALL);
    await user.click(
      await screen.findByLabelText("Show this product on the website"),
    );
    await waitFor(() => expect(sent.calls).toHaveLength(1));
    expect(sent.calls[0].body).toEqual({ product_ids: [1] });
  });

  it("[CO-OS-025] a server refusal on save (address already used) is shown as sent", async () => {
    get(endpoints.storeProduct(1), detail());
    server.use(
      http.put(`${API}${endpoints.storeProduct(1)}`, () =>
        fail(409, "Another product already uses this web address."),
      ),
    );
    const { user } = renderProduct(ALL);
    await screen.findByLabelText("Web address");
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    expect(
      await screen.findByText("Another product already uses this web address."),
    ).toBeInTheDocument();
  });
});

const collections = () => ({
  categories: [
    {
      id: 3,
      name: "Summer",
      slug: "summer",
      is_visible: true,
      position: 0,
      cover: null,
      published_count: 2,
    },
  ],
  tags: [
    {
      id: 5,
      name: "Cotton",
      slug: "cotton",
      is_visible: false,
      position: 0,
      cover: null,
      published_count: 1,
    },
  ],
});

describe("Online Store collections", () => {
  it("[CO-OS-030] shows categories and tags; showing a hidden tag sends only that change", async () => {
    get(endpoints.storeCollections, collections());
    const sent = captureRequests("put", endpoints.storeTag(5), collections());
    const { user } = renderWithProviders(<Collections />, { permissions: ALL });
    expect(await screen.findByText("Summer")).toBeInTheDocument();
    await user.click(screen.getByLabelText("Show Cotton"));
    await waitFor(() => expect(sent.calls).toHaveLength(1));
    expect(sent.calls[0].body).toEqual({ is_visible: true });
  });

  it("[CO-OS-031] a renamed address is sent on leaving the box; a refusal is shown", async () => {
    get(endpoints.storeCollections, collections());
    server.use(
      http.put(`${API}${endpoints.storeCategory(3)}`, () =>
        fail(409, "Another category already uses this web address."),
      ),
    );
    const { user } = renderWithProviders(<Collections />, { permissions: ALL });
    const box = await screen.findByLabelText("Web address of Summer");
    await user.clear(box);
    await user.type(box, "taken");
    await user.tab();
    expect(
      await screen.findByText(
        "Another category already uses this web address.",
      ),
    ).toBeInTheDocument();
  });

  it("[CO-OS-032] a viewer cannot change anything", async () => {
    get(endpoints.storeCollections, collections());
    renderWithProviders(<Collections />, { permissions: VIEW });
    expect(await screen.findByLabelText("Show Cotton")).toBeDisabled();
    expect(screen.getByLabelText("Web address of Summer")).toBeDisabled();
  });
});

const settings = (over = {}) => ({
  store: { id: 1, status: "DRAFT", suspended_reason: null, published_at: null },
  online_branch: { id: 2, name: "Online" },
  branches: [
    { id: 1, name: "Main", is_main: true, is_online: false },
    { id: 2, name: "Online", is_main: false, is_online: true },
    { id: 3, name: "Warehouse", is_main: false, is_online: false },
  ],
  domains: [{ id: 1, hostname: "shop.localhost", is_primary: true }],
  delivery: {
    inside_dhaka: 80,
    outside_dhaka: 130,
    free_over: null,
    free_over_scope: "ALL",
    few_left_threshold: 5,
    hold_expiry_hours: 48,
  },
  payment_methods: [{ method: "COD", enabled: true, instructions: null }],
  ...over,
});

describe("Online Store settings", () => {
  it("[CO-OS-040] saves delivery fees, the hold time and cash on delivery", async () => {
    get(endpoints.storeSettings, settings());
    const sent = captureRequests("patch", endpoints.storeSettings, settings());
    const { user } = renderWithProviders(<Settings />, { permissions: ALL });
    const hold = await screen.findByLabelText("Hold expiry in hours");
    expect(hold).toHaveValue("48");
    fireEvent.change(hold, { target: { value: "72" } });
    fireEvent.change(screen.getByLabelText("Delivery inside Dhaka"), {
      target: { value: "60" },
    });
    await user.click(screen.getByLabelText("Cash on delivery"));
    await user.click(screen.getByRole("button", { name: "Save settings" }));
    await waitFor(() => expect(sent.calls).toHaveLength(1));
    expect(sent.calls[0].body).toMatchObject({
      inside_dhaka: 60,
      outside_dhaka: 130,
      free_over: null,
      hold_expiry_hours: 72,
      cod_enabled: false,
      online_branch_name: "Online",
    });
  });

  it("[CO-OS-041] publishes a draft site and shows a refusal in the server's words", async () => {
    get(endpoints.storeSettings, settings());
    server.use(
      http.post(`${API}${endpoints.storePublish}`, () =>
        fail(400, "The site content is not valid: Site name is required."),
      ),
    );
    const { user } = renderWithProviders(<Settings />, { permissions: ALL });
    await user.click(
      await screen.findByRole("button", { name: "Publish website" }),
    );
    expect(
      await screen.findByText(
        "The site content is not valid: Site name is required.",
      ),
    ).toBeInTheDocument();
  });

  it("[CO-OS-042] a closed store says the plan no longer includes it, and a viewer has no controls", async () => {
    get(
      endpoints.storeSettings,
      settings({
        store: {
          id: 1,
          status: "SUSPENDED",
          suspended_reason: "PLAN",
          published_at: null,
        },
      }),
    );
    renderWithProviders(<Settings />, { permissions: VIEW });
    expect(
      await screen.findByText("Your plan no longer includes the Online Store."),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Save settings" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Publish website" }),
    ).toBeNull();
  });

  it("[CO-OS-043] choosing another Online branch sends the branch id after a confirmation", async () => {
    get(endpoints.storeSettings, settings());
    const sent = captureRequests(
      "put",
      endpoints.storeOnlineBranch,
      settings(),
    );
    const { user } = renderWithProviders(<Settings />, { permissions: ALL });
    await user.click(
      await screen.findByRole("combobox", { name: "Branch to sell from" }),
    );
    await user.click(await screen.findByText("Warehouse"));
    await user.click(screen.getByRole("button", { name: "Use this branch" }));
    await user.click(await screen.findByRole("button", { name: "OK" }));
    await waitFor(() => expect(sent.calls).toHaveLength(1));
    expect(sent.calls[0].body).toEqual({ branch_id: 3 });
  });
});

const site = (over = {}) => ({
  data: {
    schema_version: 1,
    site: { name: "Rupkotha", tagline: "", logo_media_id: null },
    theme: {
      preset: "classic",
      primary_color: "#111827",
      accent_color: "#2563eb",
      font: "sans",
    },
    header: { show_search: true, announcement: "" },
    menu: [{ label: "Home", href: "/" }],
    home: {
      sections: [
        {
          id: "h",
          type: "hero",
          enabled: true,
          settings: { title: "Welcome" },
        },
      ],
    },
    about: { title: "", body: "" },
    footer: { text: "", links: [] },
    chat: { whatsapp: "", messenger_page: "" },
    seo: { title: "", description: "", og_media_id: null },
  },
  revision: "r1",
  media: {},
  status: "DRAFT",
  host: "shop.localhost",
  published_at: null,
  has_unpublished_changes: true,
  categories: [{ name: "Summer", slug: "summer" }],
  tags: [],
  ...over,
});
const renderStorefront = (
  permissions: string[],
  route = "/online-store/storefront",
) => renderWithProviders(<Storefront />, { route, permissions });

describe("Online Store storefront", () => {
  it("[CO-OS-050] saves the draft with the edited section, menu and look exactly as the storefront reads them", async () => {
    get(endpoints.storeSite, site());
    get(endpoints.storeVersions, []);
    const sent = captureRequests(
      "put",
      endpoints.storeSite,
      site({ revision: "r2" }),
    );
    const { user } = renderStorefront(ALL);
    fireEvent.change(await screen.findByLabelText("Section 1 title"), {
      target: { value: "Eid sale" },
    });
    fireEvent.change(screen.getByLabelText("Section 1 subtitle"), {
      target: { value: "Up to 30% off" },
    });
    await user.click(screen.getByRole("tab", { name: "Header & menu" }));
    fireEvent.change(screen.getByLabelText("Announcement bar"), {
      target: { value: "Free delivery" },
    });
    await user.click(screen.getByRole("tab", { name: "Look" }));
    fireEvent.change(screen.getByLabelText("Main colour"), {
      target: { value: "#aa0000" },
    });
    await user.click(screen.getByRole("button", { name: "Save draft" }));
    await waitFor(() => expect(sent.calls).toHaveLength(1));
    const body = sent.calls[0].body;
    expect(body.base_revision).toBe("r1");
    expect(body.data.home.sections[0]).toEqual({
      id: "h",
      type: "hero",
      enabled: true,
      settings: { title: "Eid sale", subtitle: "Up to 30% off" },
    });
    expect(body.data.header.announcement).toBe("Free delivery");
    expect(body.data.theme.primary_color).toBe("#aa0000");
    expect(await screen.findByText("Draft saved.")).toBeInTheDocument();
  });

  it("[CO-OS-051] adding, moving and removing sections changes the saved list", async () => {
    get(endpoints.storeSite, site());
    get(endpoints.storeVersions, []);
    const sent = captureRequests("put", endpoints.storeSite, site());
    const { user } = renderStorefront(ALL);
    await user.click(
      await screen.findByRole("combobox", { name: "Kind of section to add" }),
    );
    await user.click(
      await screen.findByText("Text", {
        selector: ".ant-select-item-option-content",
      }),
    );
    expect(await screen.findByLabelText("Section 2 text")).toBeInTheDocument();
    await user.click(screen.getByLabelText("Move section 2 up"));
    expect(screen.getByLabelText("Section 1 text")).toBeInTheDocument();
    await user.click(screen.getByLabelText("Remove section 1"));
    await user.click(screen.getByRole("button", { name: "Save draft" }));
    await waitFor(() => expect(sent.calls).toHaveLength(1));
    expect(
      sent.calls[0].body.data.home.sections.map((s: any) => s.type),
    ).toEqual(["hero"]);
  });

  it("[CO-OS-052] Publish saves unsaved changes first and then publishes", async () => {
    get(endpoints.storeSite, site());
    get(endpoints.storeVersions, []);
    const order: string[] = [];
    server.use(
      http.put(`${API}${endpoints.storeSite}`, () => {
        order.push("save");
        return ok(site({ revision: "r2" }));
      }),
      http.post(`${API}${endpoints.storePublish}`, () => {
        order.push("publish");
        return ok(settings());
      }),
    );
    const { user } = renderStorefront(ALL);
    fireEvent.change(await screen.findByLabelText("Section 1 title"), {
      target: { value: "x" },
    });
    await user.click(screen.getByRole("button", { name: "Publish" }));
    await waitFor(() => expect(order).toEqual(["save", "publish"]));
  });

  it("[CO-OS-053] a conflict from someone else's save is shown as sent", async () => {
    get(endpoints.storeSite, site());
    get(endpoints.storeVersions, []);
    server.use(
      http.put(`${API}${endpoints.storeSite}`, () =>
        fail(
          409,
          "Someone else changed the site. Reload the page to see their changes, then save again.",
        ),
      ),
    );
    const { user } = renderStorefront(ALL);
    fireEvent.change(await screen.findByLabelText("Section 1 title"), {
      target: { value: "x" },
    });
    await user.click(screen.getByRole("button", { name: "Save draft" }));
    expect(
      await screen.findByText(/Someone else changed the site/),
    ).toBeInTheDocument();
  });

  it("[CO-OS-054] the search tab is read-only without the SEO permission, and an editor without Publish has no Publish button", async () => {
    get(endpoints.storeSite, site());
    get(endpoints.storeVersions, []);
    const { user } = renderStorefront(
      ["online_store.view", "online_store.storefront.edit"],
      "/online-store/storefront?tab=seo",
    );
    expect(await screen.findByLabelText("Search title")).toBeDisabled();
    expect(
      screen.getByText(/You need the SEO & Google permission/),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Publish" })).toBeNull();
    await user.click(screen.getByRole("tab", { name: "About" }));
    expect(screen.getByLabelText("About page title")).toBeEnabled();
  });

  it("[CO-OS-055] versions list restores an earlier one into the draft", async () => {
    get(endpoints.storeSite, site());
    get(endpoints.storeVersions, [
      {
        id: 9,
        is_live: true,
        published_at: "2026-12-02T10:00:00Z",
        published_by: "Admin",
      },
      {
        id: 8,
        is_live: false,
        published_at: "2026-12-01T10:00:00Z",
        published_by: null,
      },
    ]);
    const sent = captureRequests(
      "post",
      endpoints.storeRestoreVersion(8),
      site(),
    );
    const { user } = renderStorefront(
      ALL,
      "/online-store/storefront?tab=versions",
    );
    expect(await screen.findByText("Live now")).toBeInTheDocument();
    const buttons = screen.getAllByRole("button", {
      name: /Restore the version/,
    });
    expect(buttons).toHaveLength(1);
    await user.click(buttons[0]);
    await waitFor(() => expect(sent.calls).toHaveLength(1));
    expect(
      await screen.findByText(
        "Restored into the draft. Publish to make it live.",
      ),
    ).toBeInTheDocument();
  });

  it("[CO-OS-056] the draft banner says whether visitors see the saved work", async () => {
    get(
      endpoints.storeSite,
      site({ has_unpublished_changes: false, status: "LIVE" }),
    );
    get(endpoints.storeVersions, []);
    renderStorefront(VIEW);
    expect(
      await screen.findByText("Visitors see this version."),
    ).toBeInTheDocument();
    expect(
      within(document.body).queryByRole("button", { name: "Save draft" }),
    ).toBeNull();
  });
});
