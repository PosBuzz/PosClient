import { screen, waitFor, within } from "@testing-library/react";
import { http } from "msw";
import { describe, expect, it } from "vitest";
import { endpoints } from "../../../api/endpoints";
import { featureHelpers } from "../../../hooks/usePlanFeatures";
import { MENU_ITEMS, visibleMenuItems } from "../../../menuItems";
import { API, fail, ok } from "../../../test/msw/api";
import { captureRequests } from "../../../test/msw/capture";
import { server } from "../../../test/msw/server";
import { renderWithProviders } from "../../../test/render";
import Tracking from "../tracking";

const MARKETING = ["online_store.view", "online_store.marketing"];
const OWNER = [...MARKETING, "online_store.secrets"];

const settings = (over: Record<string, unknown> = {}) => ({
  meta_enabled: false,
  meta_pixel_id: null,
  capi_token_set: false,
  capi_token_hint: null,
  meta_test_event_code: null,
  ga4_enabled: false,
  ga4_measurement_id: null,
  encryption_ready: true,
  recent_events: [],
  ...over,
});
const figures = (over: Record<string, unknown> = {}) => ({
  orders: 2,
  cancelled_orders: 1,
  sales: "2640.00",
  cancelled: "1330.00",
  returned: "0.00",
  net_sales: "1310.00",
  cost: "700.00",
  profit: "530.00",
  units_without_cost: 0,
  ...over,
});
const report = (over: Record<string, unknown> = {}) => ({
  from: "2026-11-01",
  to: "2026-11-30",
  group_by: "campaign",
  rows: [
    {
      source: "facebook",
      medium: "paid",
      campaign: "eid-sale",
      ...figures(),
    },
    {
      source: null,
      medium: null,
      campaign: null,
      ...figures({ orders: 1, net_sales: "500.00" }),
    },
  ],
  totals: figures({ orders: 3, net_sales: "1810.00" }),
  ...over,
});

const serveSettings = (body = settings()) =>
  server.use(http.get(`${API}${endpoints.storeTracking}`, () => ok(body)));
const connect = { route: "/?tab=connect" };

describe("Online Store Tracking & Attribution", () => {
  it("[CO-TRK-001] the menu offers the page only to someone with the Marketing permission", () => {
    const features = featureHelpers([
      { key: "online_store", label: "Online Store", limit: null },
    ]);
    const keys = (permissions: string[]) =>
      visibleMenuItems(MENU_ITEMS, permissions, features).flatMap(
        (item) => item.children?.map((child) => child.key) ?? [],
      );
    expect(keys(["online_store.view"])).not.toContain("/online-store/tracking");
    expect(keys(MARKETING)).toContain("/online-store/tracking");
  });

  it("[CO-TRK-002] shows sales by campaign with totals, orders without a campaign and how profit is worked out", async () => {
    const asked: URL[] = [];
    server.use(
      http.get(`${API}${endpoints.storeCampaignReport}`, ({ request }) => {
        asked.push(new URL(request.url));
        return ok(report());
      }),
    );
    const { user } = renderWithProviders(<Tracking />, {
      permissions: MARKETING,
    });
    expect(await screen.findByText("eid-sale")).toBeInTheDocument();
    expect(screen.getByText("facebook")).toBeInTheDocument();
    expect(screen.getByText("Direct or unknown")).toBeInTheDocument();
    expect(screen.getByText("No campaign name")).toBeInTheDocument();
    expect(screen.getByText("BDT 1810.00")).toBeInTheDocument();
    expect(
      screen.getByText(/an order counts on the day it is confirmed/),
    ).toBeInTheDocument();
    expect(screen.queryByText(/no purchase price/)).not.toBeInTheDocument();
    expect(asked[0].searchParams.get("group_by")).toBe("campaign");
    expect(asked[0].searchParams.get("from")).toMatch(/^\d{4}-\d{2}-\d{2}$/);

    await user.click(screen.getByText("By source"));
    await waitFor(() =>
      expect(asked[asked.length - 1].searchParams.get("group_by")).toBe(
        "source",
      ),
    );
  });

  it("[CO-TRK-003] warns when sold items have no purchase price, and shows a server refusal in its own words", async () => {
    server.use(
      http.get(`${API}${endpoints.storeCampaignReport}`, () =>
        ok(report({ totals: figures({ units_without_cost: 3 }) })),
      ),
    );
    const first = renderWithProviders(<Tracking />, { permissions: MARKETING });
    expect(
      await screen.findByText(/3 sold item\(s\) have no purchase price/),
    ).toBeInTheDocument();
    first.unmount();
    server.use(
      http.get(`${API}${endpoints.storeCampaignReport}`, () =>
        fail(400, "Choose a period of 400 days or less."),
      ),
    );
    renderWithProviders(<Tracking />, { permissions: MARKETING });
    expect(
      await screen.findByText("Choose a period of 400 days or less."),
    ).toBeInTheDocument();
  });

  it("[CO-TRK-004] the owner saves the Pixel ID and token; the token box empties and only the hint comes back", async () => {
    serveSettings();
    const { calls: sent } = captureRequests(
      "patch",
      endpoints.storeTracking,
      settings({
        meta_pixel_id: "123456789012345",
        capi_token_set: true,
        capi_token_hint: "••••9XyZ",
      }),
    );
    const { user } = renderWithProviders(<Tracking />, {
      ...connect,
      permissions: OWNER,
    });
    await user.type(
      await screen.findByLabelText("Pixel ID"),
      "123456789012345",
    );
    const token = screen.getByLabelText("Conversions API access token");
    expect(token).toHaveAttribute("type", "password");
    await user.type(token, "EAAGfakeaccesstoken000009XyZ");
    await user.click(
      screen.getByRole("button", { name: "Save Meta settings" }),
    );
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].body).toEqual({
      meta_pixel_id: "123456789012345",
      meta_test_event_code: null,
      capi_token: "EAAGfakeaccesstoken000009XyZ",
    });
    await waitFor(() => expect(token).toHaveValue(""));
    expect(token).toHaveAttribute("placeholder", "••••9XyZ");
  });

  it("[CO-TRK-005] saving without typing a token keeps the saved one; turning a switch on takes the typed ID with it", async () => {
    serveSettings(
      settings({
        meta_pixel_id: "123456789012345",
        capi_token_set: true,
        capi_token_hint: "••••9XyZ",
      }),
    );
    const { calls: sent } = captureRequests(
      "patch",
      endpoints.storeTracking,
      settings({ meta_pixel_id: "123456789012345" }),
    );
    const { user } = renderWithProviders(<Tracking />, {
      ...connect,
      permissions: OWNER,
    });
    await user.click(
      await screen.findByRole("button", { name: "Save Meta settings" }),
    );
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].body).not.toHaveProperty("capi_token");
    await user.type(screen.getByLabelText("Measurement ID"), "G-ABC123XYZ");
    await user.click(
      screen.getByRole("switch", { name: "Google Analytics on or off" }),
    );
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1].body).toEqual({
      ga4_enabled: true,
      ga4_measurement_id: "G-ABC123XYZ",
    });
  });

  it("[CO-TRK-006] without the Gateway keys permission everything is read-only", async () => {
    serveSettings(
      settings({
        meta_enabled: true,
        meta_pixel_id: "123456789012345",
        capi_token_set: true,
        capi_token_hint: "••••9XyZ",
      }),
    );
    renderWithProviders(<Tracking />, { ...connect, permissions: MARKETING });
    expect(await screen.findByLabelText("Pixel ID")).toBeDisabled();
    expect(screen.getByLabelText("Measurement ID")).toBeDisabled();
    expect(
      screen.getByRole("switch", { name: "Meta Pixel on or off" }),
    ).toBeDisabled();
    expect(
      screen.getByRole("button", { name: "Save Meta settings" }),
    ).toBeDisabled();
    expect(
      screen.queryByRole("button", { name: "Remove token" }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByText(/Gateway keys permission can change/),
    ).toBeInTheDocument();
  });

  it("[CO-TRK-007] lists the server purchases with their state, and removes the token only after a confirmation", async () => {
    const saved = settings({
      meta_pixel_id: "123456789012345",
      capi_token_set: true,
      capi_token_hint: "••••9XyZ",
      recent_events: [
        {
          id: 1,
          order_number: "W-1001",
          status: "FAILED",
          value: "1380.00",
          reason: "Meta refused the access token (code 190).",
          created_at: "2026-11-30T10:00:00.000Z",
          sent_at: null,
        },
      ],
    });
    serveSettings(saved);
    const { calls: sent } = captureRequests(
      "patch",
      endpoints.storeTracking,
      saved,
    );
    const { user } = renderWithProviders(<Tracking />, {
      ...connect,
      permissions: OWNER,
    });
    const row = (await screen.findByText("W-1001")).closest("tr")!;
    expect(within(row).getByText("Failed")).toBeInTheDocument();
    expect(
      within(row).getByText("Meta refused the access token (code 190)."),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Remove token" }));
    expect(sent).toHaveLength(0);
    await user.click(await screen.findByRole("button", { name: "Remove" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].body).toEqual({ remove_capi_token: true });
  });
});
