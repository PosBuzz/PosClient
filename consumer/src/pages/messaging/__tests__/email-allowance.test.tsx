import { screen, within } from "@testing-library/react";
import { http } from "msw";
import { describe, expect, it } from "vitest";
import { endpoints } from "../../../api/endpoints";
import { API, ok } from "../../../test/msw/api";
import { server } from "../../../test/msw/server";
import { renderWithProviders } from "../../../test/render";
import CampaignEdit from "../campaign-edit";
import Campaigns from "../campaigns";

const get = (path: string, body: unknown) =>
  server.use(http.get(`${API}${path}`, () => ok(body as never)));
const post = (path: string, body: unknown) =>
  server.use(http.post(`${API}${path}`, () => ok(body as never)));
const PERMS = [
  "campaigns.view",
  "campaigns.create",
  "campaigns.send",
  "campaigns.send_email",
  "messaging.view",
];
const allowance = (over = {}) => ({
  limit: 5000,
  used: 1240,
  remaining: 3760,
  month: "2026-12",
  resets_on: "2027-01-01",
  resets_text: "1 January",
  ...over,
});
const planWithEmail = () =>
  get(endpoints.features, {
    features: [{ key: "messaging.email", label: "Email messaging", limit: null }],
  });
const emailCampaign = (over = {}) => ({
  id: 7,
  name: "Eid mail",
  kind: "ONE_TIME",
  channel: "EMAIL",
  subject: "Eid at {shop_name}",
  status: "DRAFT",
  body: "Come in this week.",
  template_id: null,
  segment_id: null,
  sender_id: null,
  promotion_id: null,
  unique_codes: false,
  offer_url: null,
  opt_out_link: false,
  start_at: null,
  end_at: null,
  send_minute: null,
  recurrence: null,
  next_run_at: null,
  last_run_at: null,
  last_run: null,
  runs: [],
  ...over,
});
const emailEstimate = (email_allowance: object | null) => ({
  channel: "EMAIL",
  audience: { reachable: 6, opted_out: 0 },
  sender: null,
  sender_problem: null,
  sample_text: "",
  segments: 0,
  encoding: null,
  unit_poisha: 0,
  per_message_poisha: 0,
  estimated_total_poisha: 0,
  balance_poisha: 0,
  shortfall_poisha: 0,
  shortfall_text: null,
  warnings: [],
  ...(email_allowance ? { email_allowance } : {}),
});
function arrangeEditor(campaign: object) {
  get(endpoints.audiences, []);
  get(endpoints.messageTemplates, []);
  get(endpoints.promotionChoices, []);
  get(endpoints.smsSenderIds, []);
  get(endpoints.campaign(7), campaign);
}

describe("Email allowance on the campaign screens (D-120)", () => {
  it("[CO-EALW-001] the campaigns list shows how much of the month's email allowance is used and when it resets, and a paused campaign says why", async () => {
    planWithEmail();
    get(endpoints.campaignsEmailAllowance, allowance());
    get(endpoints.campaigns, [
      emailCampaign({
        status: "PAUSED",
        last_run: {
          accepted: 3,
          skipped: 0,
          status: "PAUSED",
          error:
            "Paused: Your plan's email allowance for this month is used up (3 of 3).",
        },
      }),
    ]);
    renderWithProviders(<Campaigns />, { permissions: PERMS });
    const box = await screen.findByTestId("email-allowance");
    expect(
      within(box).getByText("1,240 of 5,000 emails this month. Resets on 1 January."),
    ).toBeInTheDocument();
    expect(
      await screen.findByText(/email allowance for this month is used up/),
    ).toBeInTheDocument();
  });

  it("[CO-EALW-002] a plan with no limit shows no usage bar at all", async () => {
    planWithEmail();
    get(endpoints.campaignsEmailAllowance, allowance({ limit: null, remaining: null, used: 0 }));
    get(endpoints.campaigns, []);
    renderWithProviders(<Campaigns />, { permissions: PERMS });
    await screen.findByText("No campaigns yet");
    expect(screen.queryByTestId("email-allowance")).toBeNull();
  });

  it("[CO-EALW-003] an email campaign's estimate says whether the audience fits in what is left and how many it will reach", async () => {
    planWithEmail();
    get(endpoints.campaignsEmailAllowance, allowance({ limit: 10, used: 6, remaining: 4 }));
    arrangeEditor(emailCampaign());
    post(
      endpoints.campaignsEstimate,
      emailEstimate({
        ...allowance({ limit: 10, used: 6, remaining: 4 }),
        audience: 6,
        will_send: 4,
        fits: false,
        message:
          "Only 4 emails are left this month. This campaign sends to the first 4 of 6 people, then pauses.",
      }),
    );
    renderWithProviders(<CampaignEdit />, {
      permissions: PERMS,
      route: "/messaging/campaigns/7",
      path: "/messaging/campaigns/:id",
    });
    expect(
      await screen.findByText(/Only 4 emails are left this month/),
    ).toBeInTheDocument();
    expect(
      await screen.findByText("6 of 10 emails this month. Resets on 1 January."),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Send now|Schedule/ })).toBeEnabled();
  });

  it("[CO-EALW-004] with nothing left, sending is switched off and the page says when it resets", async () => {
    planWithEmail();
    get(endpoints.campaignsEmailAllowance, allowance({ limit: 10, used: 10, remaining: 0 }));
    arrangeEditor(emailCampaign());
    post(
      endpoints.campaignsEstimate,
      emailEstimate({
        ...allowance({ limit: 10, used: 10, remaining: 0 }),
        audience: 6,
        will_send: 0,
        fits: false,
        message: "Your plan's email allowance for this month is used up (10 of 10).",
      }),
    );
    renderWithProviders(<CampaignEdit />, {
      permissions: PERMS,
      route: "/messaging/campaigns/7",
      path: "/messaging/campaigns/:id",
    });
    expect(
      await screen.findByText(/You cannot send until the email allowance resets on 1 January/),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Send now|Schedule/ })).toBeDisabled();
  });
});
