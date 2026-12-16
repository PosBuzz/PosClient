import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { http } from "msw";
import { describe, expect, it, vi } from "vitest";
import { endpoints } from "../../../api/endpoints";
import { API, fail, ok } from "../../../test/msw/api";
import { captureRequests } from "../../../test/msw/capture";
import { server } from "../../../test/msw/server";
import { renderWithProviders } from "../../../test/render";
import Audiences, { describeFilter } from "../audiences";
import Automations from "../automations";
import CampaignEdit, { fromTime, toTime } from "../campaign-edit";
import CampaignReports from "../campaign-reports";
import Campaigns from "../campaigns";
import PromoCodes from "../promo-codes";
import Templates from "../templates";

const get = (path: string, body: unknown) =>
  server.use(http.get(`${API}${path}`, () => ok(body as never)));
const VIEW = ["campaigns.view"];
const ALL = [
  "campaigns.view",
  "campaigns.create",
  "campaigns.send",
  "messaging.view",
  "messaging.templates",
];

const campaign = (over = {}) => ({
  id: 7,
  name: "Eid sale",
  kind: "ONE_TIME",
  channel: "SMS",
  subject: null,
  status: "DRAFT",
  body: "ঈদ অফার {customer_name}",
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
const estimate = (over = {}) => ({
  audience: { reachable: 120, opted_out: 4 },
  sender: "PosBuzz",
  sender_problem: null,
  sample_text: "ঈদ অফার রিমা",
  segments: 1,
  encoding: "UCS-2",
  unit_poisha: 31,
  per_message_poisha: 31,
  estimated_total_poisha: 3720,
  balance_poisha: 10000,
  shortfall_poisha: 0,
  shortfall_text: null,
  warnings: [],
  ...over,
});
function arrangeEditor(over = {}, est = estimate()) {
  get(endpoints.audiences, [
    { id: 3, name: "Regulars", filter: { mode: "FILTER" } },
  ]);
  get(endpoints.messageTemplates, [
    { id: 1, name: "Eid", body: "ঈদ {shop_name}" },
  ]);
  get(endpoints.promotionChoices, []);
  get(endpoints.smsSenderIds, []);
  get(endpoints.campaign(7), campaign(over));
  return captureRequests("post", endpoints.campaignsEstimate, est);
}

describe("Campaigns list", () => {
  it("[CO-CAMP-001] shows each campaign with its status, and only the actions its state allows", async () => {
    const errors = vi.spyOn(console, "error");
    get(endpoints.campaigns, [
      campaign({ id: 1, name: "Draft one" }),
      campaign({
        id: 2,
        name: "Live one",
        status: "SCHEDULED",
        next_run_at: "2026-12-05T04:00:00Z",
      }),
      campaign({ id: 3, name: "Stopped one", status: "PAUSED" }),
      campaign({
        id: 4,
        name: "Done one",
        status: "COMPLETED",
        last_run: { accepted: 90, skipped: 3, status: "STOPPED" },
      }),
    ]);
    renderWithProviders(<Campaigns />, { permissions: ALL });
    const live = (await screen.findByText("Live one")).closest(
      "tr",
    ) as HTMLElement;
    expect(within(live).getByText("Scheduled")).toBeInTheDocument();
    expect(
      within(live).getByRole("button", { name: "Pause" }),
    ).toBeInTheDocument();
    const paused = screen.getByText("Stopped one").closest("tr") as HTMLElement;
    expect(
      within(paused).getByRole("button", { name: "Resume" }),
    ).toBeInTheDocument();
    const draft = screen.getByText("Draft one").closest("tr") as HTMLElement;
    expect(
      within(draft).getByRole("button", { name: "Review and send" }),
    ).toBeInTheDocument();
    expect(within(draft).queryByRole("button", { name: "Pause" })).toBeNull();
    const done = screen.getByText("Done one").closest("tr") as HTMLElement;
    expect(
      within(done).getByText("90 sent, 3 held back (stopped)"),
    ).toBeInTheDocument();
    expect(errors).not.toHaveBeenCalled();
  });

  it("[CO-CAMP-002] a viewer sees no create or send controls", async () => {
    get(endpoints.campaigns, [campaign({ status: "SCHEDULED" })]);
    renderWithProviders(<Campaigns />, { permissions: VIEW });
    await screen.findByText("Eid sale");
    expect(screen.queryByRole("button", { name: "New campaign" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Pause" })).toBeNull();
  });

  it("[CO-CAMP-003] pausing sends the action and an error from the server is shown as its message", async () => {
    get(endpoints.campaigns, [campaign({ status: "SCHEDULED" })]);
    const pause = captureRequests(
      "post",
      endpoints.campaignPause(7),
      campaign({ status: "PAUSED" }),
    );
    const { user } = renderWithProviders(<Campaigns />, { permissions: ALL });
    await user.click(await screen.findByRole("button", { name: "Pause" }));
    await waitFor(() => expect(pause.calls).toHaveLength(1));
    server.use(
      http.post(`${API}${endpoints.campaignPause(7)}`, () =>
        fail(409, "Only a scheduled or running campaign can be paused."),
      ),
    );
    await user.click(await screen.findByRole("button", { name: "Pause" }));
    expect(
      await screen.findByText(
        "Only a scheduled or running campaign can be paused.",
      ),
    ).toBeInTheDocument();
  });

  it("[CO-CAMP-004] a failed load says so in plain words", async () => {
    server.use(
      http.get(`${API}${endpoints.campaigns}`, () =>
        fail(500, "The server had a problem."),
      ),
    );
    renderWithProviders(<Campaigns />, { permissions: ALL });
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "The server had a problem.",
    );
  });
});

describe("Campaign editor", () => {
  it("[CO-CAMP-010] shows the live audience, parts and cost the server works out, and the preview text", async () => {
    const q = arrangeEditor();
    renderWithProviders(<CampaignEdit />, {
      permissions: ALL,
      route: "/messaging/campaigns/7",
      path: "/messaging/campaigns/:id",
    });
    expect(
      await screen.findByText("People who will get it"),
    ).toBeInTheDocument();
    expect(await screen.findByText("120")).toBeInTheDocument();
    expect(screen.getByText("৳37.20")).toBeInTheDocument();
    expect(
      screen.getByText("4 opted out and are left out."),
    ).toBeInTheDocument();
    expect(
      screen.getByText("ঈদ অফার রিমা", { exact: false }),
    ).toBeInTheDocument();
    await waitFor(() => expect(q.calls.length).toBeGreaterThan(0));
    expect(q.calls[0].body).toMatchObject({
      body: "ঈদ অফার {customer_name}",
      segment_id: null,
      opt_out_link: false,
    });
  });

  it("[CO-CAMP-011] a balance that falls short shows how much is missing and the send button stays off", async () => {
    arrangeEditor(
      {},
      estimate({
        shortfall_poisha: 500,
        shortfall_text: "You need ৳5.00 more.",
      }),
    );
    renderWithProviders(<CampaignEdit />, {
      permissions: ALL,
      route: "/messaging/campaigns/7",
      path: "/messaging/campaigns/:id",
    });
    expect(await screen.findByText("You need ৳5.00 more.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Send now" })).toBeDisabled();
    expect(
      screen.getByText("You cannot send until the balance covers the cost."),
    ).toBeInTheDocument();
  });

  it("[CO-CAMP-012] sending a draft calls the send action; a server refusal is shown", async () => {
    arrangeEditor();
    const send = captureRequests(
      "post",
      endpoints.campaignSend(7),
      campaign({ status: "SCHEDULED" }),
    );
    const { user } = renderWithProviders(<CampaignEdit />, {
      permissions: ALL,
      route: "/messaging/campaigns/7",
      path: "/messaging/campaigns/:id",
    });
    await screen.findByText("120");
    await user.click(screen.getByRole("button", { name: "Send now" }));
    await waitFor(() => expect(send.calls).toHaveLength(1));
    server.use(
      http.post(`${API}${endpoints.campaignSend(7)}`, () =>
        fail(
          409,
          "Not enough balance. You need ৳1.00 more. Top up and try again.",
        ),
      ),
    );
    await user.click(screen.getByRole("button", { name: "Send now" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Not enough balance",
    );
  });

  it("[CO-CAMP-013] a test message goes to the number typed, with one key per message", async () => {
    arrangeEditor();
    const test = captureRequests("post", endpoints.campaignTestSend(7), {
      status: "accepted",
    });
    const { user } = renderWithProviders(<CampaignEdit />, {
      permissions: ALL,
      route: "/messaging/campaigns/7",
      path: "/messaging/campaigns/:id",
    });
    await screen.findByText("120");
    const phone = screen.getByLabelText("Test phone number");
    expect(screen.getByRole("button", { name: "Send a test" })).toBeDisabled();
    await user.type(phone, "01711223344");
    await user.click(screen.getByRole("button", { name: "Send a test" }));
    await waitFor(() => expect(test.calls).toHaveLength(1));
    expect(test.calls[0].body.phone).toBe("01711223344");
    expect(test.calls[0].body.idempotency_key).toMatch(/[0-9a-f-]{36}/);
    expect(await screen.findByText("Test message sent.")).toBeInTheDocument();
  });

  it("[CO-CAMP-014] a new campaign is saved with its audience, offer and schedule fields; recurring shows its rule", async () => {
    get(endpoints.audiences, [
      { id: 3, name: "Regulars", filter: { mode: "FILTER" } },
    ]);
    get(endpoints.messageTemplates, []);
    get(endpoints.promotionChoices, []);
    get(endpoints.smsSenderIds, []);
    captureRequests("post", endpoints.campaignsEstimate, estimate());
    const create = captureRequests(
      "post",
      endpoints.campaigns,
      campaign({ id: 9 }),
    );
    const { user } = renderWithProviders(<CampaignEdit />, {
      permissions: ALL,
      route: "/messaging/campaigns/new",
      path: "/messaging/campaigns/:id",
    });
    await user.type(
      await screen.findByLabelText("Campaign name"),
      "Friday news",
    );
    await user.click(screen.getByLabelText("Repeating"));
    expect(
      await screen.findByRole("combobox", { name: "Repeats" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("combobox", { name: "Days of the week" }),
    ).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Message"), {
      target: { value: "নতুন {customer_name}" },
    });
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(create.calls).toHaveLength(1));
    expect(create.calls[0].body).toMatchObject({
      name: "Friday news",
      kind: "RECURRING",
      body: "নতুন {customer_name}",
      recurrence: { frequency: "WEEKLY", minute: 600, weekdays: [5] },
      send_minute: null,
    });
  });

  it("[CO-CAMP-015] a campaign that has run shows its results and runs, and cannot be edited", async () => {
    arrangeEditor({
      status: "COMPLETED",
      runs: [
        {
          id: 1,
          campaign_id: 7,
          scheduled_for: "2026-12-01T05:00:00Z",
          status: "COMPLETED",
          audience_total: 3,
          accepted: 3,
          skipped: 0,
          failed: 0,
          error: null,
          started_at: null,
          finished_at: null,
        },
      ],
    });
    get(endpoints.campaignReport(7), {
      recipients: 3,
      sent: 3,
      delivered: 2,
      sent_not_delivered: 1,
      failed: 0,
      held_back: 0,
      cost_poisha: 93,
      clicks: 2,
      clickers: 2,
      codes_made: 3,
      codes_redeemed: 1,
      sales_attributed: 1,
      sales_attributed_amount: 500,
      attribution_days: 7,
    });
    get(endpoints.campaignRecipients(7), {
      items: [
        {
          id: 1,
          run_id: 1,
          customer_name: "Rima",
          phone: "8801711000001",
          status: "ACCEPTED",
          error: null,
          message_status: "SENT",
          delivery_status: "DELIVERED",
          charged_poisha: 31,
        },
      ],
      next_cursor: null,
    });
    renderWithProviders(<CampaignEdit />, {
      permissions: ALL,
      route: "/messaging/campaigns/7",
      path: "/messaging/campaigns/:id",
    });
    expect(
      await screen.findByText("Sent, not delivered (charged)"),
    ).toBeInTheDocument();
    expect(await screen.findByText("Rima")).toBeInTheDocument();
    expect(screen.getByText(/Sales within 7 days/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
    expect(screen.getByLabelText("Campaign name")).toBeDisabled();
  });

  it("[CO-CAMP-016] time helpers convert minutes and clock text both ways", () => {
    expect(toTime(630)).toBe("10:30");
    expect(toTime(null)).toBe("");
    expect(fromTime("10:30")).toBe(630);
    expect(fromTime("24:00")).toBeNull();
    expect(fromTime("nope")).toBeNull();
  });
});

describe("Audiences", () => {
  it("[CO-CAMP-020] lists audiences in words; a new one shows a live count and saves the rules typed", async () => {
    get(endpoints.audiences, [
      {
        id: 1,
        name: "Big spenders",
        filter: { mode: "FILTER", min_spent: 5000, never_purchased: false },
      },
    ]);
    const preview = captureRequests("post", endpoints.audiencePreview, {
      reachable: 42,
      opted_out: 1,
    });
    const create = captureRequests("post", endpoints.audiences, {
      id: 2,
      name: "Lapsed",
      filter: { mode: "FILTER" },
    });
    const { user } = renderWithProviders(<Audiences />, { permissions: ALL });
    expect(
      await screen.findByText("Spent at least (taka): 5000"),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "New audience" }));
    await user.type(await screen.findByLabelText("Audience name"), "Lapsed");
    fireEvent.change(screen.getByLabelText("Has not bought for (days)"), {
      target: { value: "30" },
    });
    expect(
      await screen.findByText("42 people can get a message (1 opted out)"),
    ).toBeInTheDocument();
    await waitFor(() =>
      expect(
        preview.calls.some((c) => c.body.filter.last_purchase_days_min === 30),
      ).toBe(true),
    );
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(create.calls).toHaveLength(1));
    expect(create.calls[0].body).toEqual({
      name: "Lapsed",
      filter: { mode: "FILTER", last_purchase_days_min: 30 },
    });
  });

  it("[CO-CAMP-021] a list of numbers needs the consent box, and the server's refusal is shown", async () => {
    get(endpoints.audiences, []);
    captureRequests("post", endpoints.audiencePreview, {
      reachable: 2,
      opted_out: 0,
    });
    server.use(
      http.post(`${API}${endpoints.audiences}`, () =>
        fail(
          400,
          "Confirm that the people on this list agreed to receive your messages.",
        ),
      ),
    );
    const { user } = renderWithProviders(<Audiences />, { permissions: ALL });
    await user.click(
      await screen.findByRole("button", { name: "New audience" }),
    );
    await user.type(await screen.findByLabelText("Audience name"), "Pasted");
    await user.click(screen.getByLabelText("A list of numbers"));
    fireEvent.change(await screen.findByLabelText("Mobile numbers"), {
      target: { value: "01711000001\n01711000002" },
    });
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "agreed to receive your messages",
    );
  });

  it("[CO-CAMP-022] describeFilter reads every rule in plain words", () => {
    expect(describeFilter({ mode: "FILTER" })).toBe("Every customer");
    expect(describeFilter({ mode: "LIST", phones: ["a", "b"] })).toBe(
      "2 listed numbers",
    );
    expect(
      describeFilter({
        mode: "FILTER",
        has_due: true,
        ordered_online: true,
        birthday_month: 4,
        customer_types: ["wholesale"],
      }),
    ).toBe("Owes money; Ordered online; Birthday month 4; Type: wholesale");
  });
});

describe("Templates", () => {
  it("[CO-CAMP-030] a template is saved with its text, and a viewer cannot add one", async () => {
    get(endpoints.messageTemplates, [
      { id: 1, name: "Eid", body: "ঈদ মোবারক" },
    ]);
    const create = captureRequests("post", endpoints.messageTemplates, {
      id: 2,
      name: "New",
      body: "x",
    });
    const { user, unmount } = renderWithProviders(<Templates />, {
      permissions: ALL,
    });
    expect(await screen.findByText("ঈদ মোবারক")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "New template" }));
    await user.type(await screen.findByLabelText("Template name"), "Welcome");
    fireEvent.change(screen.getByLabelText("Message"), {
      target: { value: "স্বাগতম {customer_name}" },
    });
    await user.click(screen.getByRole("button", { name: "{shop_name}" }));
    expect(screen.getByText(/parts?\b/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(create.calls).toHaveLength(1));
    expect(create.calls[0].body.name).toBe("Welcome");
    expect(create.calls[0].body.body).toContain("{shop_name}");
    unmount();
    renderWithProviders(<Templates />, { permissions: ["messaging.view"] });
    await screen.findByText("ঈদ মোবারক");
    expect(screen.queryByRole("button", { name: "New template" })).toBeNull();
  });

  it("[CO-CAMP-031] an unknown variable refused by the server is shown", async () => {
    get(endpoints.messageTemplates, []);
    server.use(
      http.post(`${API}${endpoints.messageTemplates}`, () =>
        fail(400, "{nope} is not a known variable."),
      ),
    );
    const { user } = renderWithProviders(<Templates />, { permissions: ALL });
    await user.click(
      await screen.findByRole("button", { name: "New template" }),
    );
    await user.type(await screen.findByLabelText("Template name"), "Bad");
    fireEvent.change(screen.getByLabelText("Message"), {
      target: { value: "hi {nope}" },
    });
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "{nope} is not a known variable.",
    );
  });
});

describe("Automations", () => {
  const automation = (over = {}) => ({
    id: 5,
    name: "Win back",
    trigger: "DAYS_SINCE_LAST_PURCHASE",
    status: "DRAFT",
    params: { days: 30 },
    delay_minutes: 0,
    window_start: null,
    window_end: null,
    body: "আবার আসুন",
    channel: "SMS",
    subject: null,
    segment_id: null,
    sender_id: null,
    promotion_id: null,
    unique_codes: false,
    offer_url: null,
    opt_out_link: false,
    occurrences: { DONE: 4, PENDING: 1 },
    ...over,
  });

  it("[CO-CAMP-040] lists automations with their counts; turning one on calls activate and a refusal is shown", async () => {
    get(endpoints.automations, [automation()]);
    const on = captureRequests(
      "post",
      endpoints.automationActivate(5),
      automation({ status: "ACTIVE" }),
    );
    const { user } = renderWithProviders(<Automations />, { permissions: ALL });
    expect(
      await screen.findByText("4 sent, 1 waiting, 0 skipped"),
    ).toBeInTheDocument();
    expect(
      screen.getByText("Days since the last purchase (win-back)"),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Turn on" }));
    await waitFor(() => expect(on.calls).toHaveLength(1));
    server.use(
      http.post(`${API}${endpoints.automationActivate(5)}`, () =>
        fail(403, "Your plan doesn't include SMS messaging."),
      ),
    );
    await user.click(screen.getByRole("button", { name: "Turn on" }));
    expect(
      await screen.findByText("Your plan doesn't include SMS messaging."),
    ).toBeInTheDocument();
  });

  it("[CO-CAMP-041] a new automation saves its trigger settings; a service message cannot carry an offer", async () => {
    get(endpoints.automations, []);
    get(endpoints.audiences, []);
    get(endpoints.promotionChoices, []);
    const create = captureRequests("post", endpoints.automations, automation());
    const { user } = renderWithProviders(<Automations />, { permissions: ALL });
    await user.click(
      await screen.findByRole("button", { name: "New automation" }),
    );
    await user.type(
      await screen.findByLabelText("Automation name"),
      "Win back",
    );
    await user.click(screen.getByRole("combobox", { name: "Send when" }));
    await user.click(
      await screen.findByText("Days since the last purchase (win-back)"),
    );
    fireEvent.change(await screen.findByLabelText("Number of days"), {
      target: { value: "30" },
    });
    fireEvent.change(screen.getByLabelText("Message"), {
      target: { value: "আবার আসুন {customer_name}" },
    });
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(create.calls).toHaveLength(1));
    expect(create.calls[0].body).toMatchObject({
      name: "Win back",
      trigger: "DAYS_SINCE_LAST_PURCHASE",
      params: { days: 30 },
      delay_minutes: 0,
    });
  });

  it("[CO-EAUTO-001] an email automation needs a subject, is sent without an SMS sender or stop-link switch, and saves its channel and subject", async () => {
    get(endpoints.automations, []);
    get(endpoints.audiences, []);
    get(endpoints.promotionChoices, []);
    get(endpoints.features, {
      features: [
        { key: "messaging.email", label: "Email messaging", limit: null },
      ],
    });
    const create = captureRequests(
      "post",
      endpoints.automations,
      automation({ channel: "EMAIL", subject: "Thanks" }),
    );
    const { user } = renderWithProviders(<Automations />, {
      permissions: [...ALL, "campaigns.send_email"],
    });
    await user.click(
      await screen.findByRole("button", { name: "New automation" }),
    );
    await user.type(
      await screen.findByLabelText("Automation name"),
      "Thank you mail",
    );
    await user.click(await screen.findByRole("radio", { name: "Email" }));
    fireEvent.change(await screen.findByLabelText("Message"), {
      target: { value: "Thank you {customer_name}" },
    });
    // no subject yet: it cannot be saved
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
    expect(screen.queryByLabelText("Add a stop-messages link")).toBeNull();
    expect(
      screen.getByText(/Every email has an unsubscribe link/),
    ).toBeInTheDocument();
    await user.type(screen.getByLabelText("Subject"), "Thanks from us");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(create.calls).toHaveLength(1));
    expect(create.calls[0].body).toMatchObject({
      name: "Thank you mail",
      channel: "EMAIL",
      subject: "Thanks from us",
      sender_id: null,
      opt_out_link: false,
    });
  });

  it("[CO-EAUTO-002] Email cannot be chosen when the plan lacks it; an email automation is switched on only with the email permission; the channel cannot change when editing", async () => {
    get(endpoints.automations, [
      automation({ channel: "EMAIL", subject: "Thanks", name: "Mail one" }),
    ]);
    get(endpoints.audiences, []);
    get(endpoints.promotionChoices, []);
    get(endpoints.features, { features: [] });
    const { user, unmount } = renderWithProviders(<Automations />, {
      permissions: ALL,
    });
    expect(await screen.findByText("Mail one")).toBeInTheDocument();
    // campaigns.send alone does not let a person switch an email automation on
    expect(screen.queryByRole("button", { name: "Turn on" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "New automation" }));
    expect(
      await screen.findByRole("radio", { name: "Email (not in your plan)" }),
    ).toBeDisabled();
    unmount();

    get(endpoints.features, {
      features: [
        { key: "messaging.email", label: "Email messaging", limit: null },
      ],
    });
    const second = renderWithProviders(<Automations />, {
      permissions: [
        "campaigns.view",
        "campaigns.create",
        "campaigns.send_email",
      ],
    });
    expect(await screen.findByText("Mail one")).toBeInTheDocument();
    expect(
      await screen.findByRole("button", { name: "Turn on" }),
    ).toBeInTheDocument();
    await second.user.click(screen.getByRole("button", { name: "Edit" }));
    expect(await screen.findByRole("radio", { name: "Email" })).toBeDisabled();
    expect(screen.getByLabelText("Subject")).toHaveValue("Thanks");
  });

  it("[CO-CAMP-042] the order-status trigger explains it cannot carry an offer", async () => {
    get(endpoints.automations, []);
    get(endpoints.audiences, []);
    get(endpoints.promotionChoices, []);
    const { user } = renderWithProviders(<Automations />, { permissions: ALL });
    await user.click(
      await screen.findByRole("button", { name: "New automation" }),
    );
    await user.click(
      await screen.findByRole("combobox", { name: "Send when" }),
    );
    await user.click(await screen.findByText("Online order status changes"));
    expect(
      await screen.findByText(/cannot carry an offer/),
    ).toBeInTheDocument();
    expect(screen.queryByLabelText("Offer page address")).toBeNull();
  });
});

describe("Promo codes", () => {
  it("[CO-CAMP-050] codes are listed with their use; one is made with its limit and switched off", async () => {
    get(endpoints.promoCodes, {
      total: 1,
      items: [
        {
          id: 1,
          code: "EID20",
          kind: "SHARED",
          promotion_id: 4,
          promotion: { id: 4, name: "Eid 20%" },
          max_redemptions: 5,
          redeemed_count: 2,
          expires_at: null,
          active: true,
        },
      ],
    });
    get(endpoints.promotionChoices, [{ id: 4, name: "Eid 20%" }]);
    const create = captureRequests("post", endpoints.promoCodes, { id: 2 });
    const off = captureRequests("patch", endpoints.promoCode(1), { id: 1 });
    const { user } = renderWithProviders(<PromoCodes />, { permissions: ALL });
    expect(await screen.findByText("2 of 5")).toBeInTheDocument();
    await user.click(screen.getByLabelText("Code EID20 on"));
    await waitFor(() => expect(off.calls).toHaveLength(1));
    expect(off.calls[0].body).toEqual({ active: false });
    await user.click(screen.getByRole("button", { name: "New code" }));
    await user.type(await screen.findByLabelText("Code"), "ramadan10");
    await user.click(screen.getByRole("combobox", { name: "Offer" }));
    await user.click(await screen.findByTitle("Eid 20%"));
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(create.calls).toHaveLength(1));
    expect(create.calls[0].body).toMatchObject({
      code: "RAMADAN10",
      promotion_id: 4,
      max_redemptions: null,
    });
  });

  it("[CO-CAMP-051] a used code has no delete button, and a viewer cannot change anything", async () => {
    get(endpoints.promoCodes, {
      total: 1,
      items: [
        {
          id: 1,
          code: "EID20",
          kind: "SHARED",
          promotion_id: 4,
          promotion: { id: 4, name: "Eid" },
          max_redemptions: null,
          redeemed_count: 1,
          expires_at: null,
          active: true,
        },
      ],
    });
    get(endpoints.promotionChoices, []);
    renderWithProviders(<PromoCodes />, { permissions: VIEW });
    await screen.findByText("EID20");
    expect(screen.queryByRole("button", { name: "Delete" })).toBeNull();
    expect(screen.queryByRole("button", { name: "New code" })).toBeNull();
    expect(screen.getByLabelText("Code EID20 on")).toBeDisabled();
  });
});

describe("Campaign results and rules", () => {
  it("[CO-CAMP-060] shows the 30-day numbers and saves the rules, with quiet hours only when both are set", async () => {
    get(endpoints.campaignSummary, {
      since: "2026-11-01",
      messages: 120,
      delivered: 100,
      cost_poisha: 3720,
      clicks: 30,
      codes_redeemed: 8,
    });
    get(endpoints.campaignSettings, {
      attribution_days: 7,
      automation_minute: 600,
      quiet_start_minute: null,
      quiet_end_minute: null,
    });
    const save = captureRequests("put", endpoints.campaignSettings, {});
    const { user } = renderWithProviders(<CampaignReports />, {
      permissions: ALL,
    });
    expect(await screen.findByText("120")).toBeInTheDocument();
    expect(screen.getByText("৳37.20")).toBeInTheDocument();
    fireEvent.change(await screen.findByLabelText("Attribution days"), {
      target: { value: "14" },
    });
    fireEvent.change(screen.getByLabelText("Quiet from"), {
      target: { value: "22:00" },
    });
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(save.calls).toHaveLength(1));
    expect(save.calls[0].body).toEqual({
      attribution_days: 14,
      automation_minute: 600,
      quiet_start_minute: null,
      quiet_end_minute: null,
    });
    fireEvent.change(screen.getByLabelText("Quiet until"), {
      target: { value: "08:00" },
    });
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(save.calls).toHaveLength(2));
    expect(save.calls[1].body).toMatchObject({
      quiet_start_minute: 1320,
      quiet_end_minute: 480,
    });
  });
});

const EMAIL_ALL = [...ALL, "campaigns.send_email"];
const SMS_FEATURE = { key: "messaging.sms", label: "SMS", limit: null };
const EMAIL_FEATURE = {
  key: "messaging.email",
  label: "Email messaging",
  limit: null,
};
// a shop with SMS; `on` adds email too
const withEmailPlan = (on = true) =>
  get(endpoints.features, {
    features: on ? [SMS_FEATURE, EMAIL_FEATURE] : [SMS_FEATURE],
  });
const emailEstimate = (over = {}) =>
  estimate({
    channel: "EMAIL",
    audience: { reachable: 42, opted_out: 5 },
    sender: null,
    sample_text: "",
    segments: 0,
    encoding: null,
    unit_poisha: 0,
    per_message_poisha: 0,
    estimated_total_poisha: 0,
    balance_poisha: 0,
    ...over,
  });
const emailCampaign = (over = {}) =>
  campaign({
    channel: "EMAIL",
    subject: "Eid at {shop_name}",
    body: "Come in this week.\n\nSee you.",
    ...over,
  });

describe("Email campaigns (D-112)", () => {
  it("[CO-ECAMP-001] a new email campaign asks for a subject, has no sender or stop-messages link, and is saved with its channel", async () => {
    withEmailPlan();
    get(endpoints.audiences, []);
    get(endpoints.messageTemplates, []);
    get(endpoints.promotionChoices, []);
    get(endpoints.smsSenderIds, []);
    const estimates = captureRequests(
      "post",
      endpoints.campaignsEstimate,
      emailEstimate(),
    );
    const create = captureRequests(
      "post",
      endpoints.campaigns,
      emailCampaign({ id: 9 }),
    );
    const { user } = renderWithProviders(<CampaignEdit />, {
      permissions: EMAIL_ALL,
      route: "/messaging/campaigns/new",
      path: "/messaging/campaigns/:id",
    });
    await user.type(await screen.findByLabelText("Campaign name"), "Eid mail");
    // SMS is the default: no subject yet
    expect(screen.queryByLabelText("Subject")).toBeNull();
    expect(
      screen.getByRole("combobox", { name: "Send from" }),
    ).toBeInTheDocument();
    await user.click(await screen.findByRole("radio", { name: "Email" }));
    expect(await screen.findByLabelText("Subject")).toBeInTheDocument();
    expect(screen.queryByRole("combobox", { name: "Send from" })).toBeNull();
    expect(screen.queryByLabelText("Add a stop-messages link")).toBeNull();
    expect(
      screen.getByText(/Every email has an unsubscribe link/),
    ).toBeInTheDocument();
    await user.type(screen.getByLabelText("Subject"), "Eid at {{shop_name}");
    fireEvent.change(screen.getByLabelText("Message"), {
      target: { value: "Come in this week." },
    });
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(create.calls).toHaveLength(1));
    expect(create.calls[0].body).toMatchObject({
      name: "Eid mail",
      channel: "EMAIL",
      subject: "Eid at {shop_name}",
      body: "Come in this week.",
      sender_id: null,
      opt_out_link: false,
    });
    await waitFor(() =>
      expect(estimates.calls[estimates.calls.length - 1]?.body.channel).toBe(
        "EMAIL",
      ),
    );
  });

  it("[CO-ECAMP-002] a plan without email offers no email option and says so", async () => {
    withEmailPlan(false);
    get(endpoints.audiences, []);
    get(endpoints.messageTemplates, []);
    get(endpoints.promotionChoices, []);
    get(endpoints.smsSenderIds, []);
    captureRequests("post", endpoints.campaignsEstimate, estimate());
    renderWithProviders(<CampaignEdit />, {
      permissions: EMAIL_ALL,
      route: "/messaging/campaigns/new",
      path: "/messaging/campaigns/:id",
    });
    const option = await screen.findByRole("radio", {
      name: "Email (not in your plan)",
    });
    expect(option).toBeDisabled();
  });

  it("[CO-ECAMP-010] an email-only plan starts a new campaign as email, offers no SMS and never asks for sender IDs", async () => {
    get(endpoints.features, { features: [EMAIL_FEATURE] });
    get(endpoints.audiences, []);
    get(endpoints.messageTemplates, []);
    get(endpoints.promotionChoices, []);
    let senderCalls = 0;
    server.use(
      http.get(`${API}${endpoints.smsSenderIds}`, () => {
        senderCalls += 1;
        return ok([] as never);
      }),
    );
    const estimates = captureRequests(
      "post",
      endpoints.campaignsEstimate,
      emailEstimate(),
    );
    const create = captureRequests(
      "post",
      endpoints.campaigns,
      emailCampaign({ id: 9 }),
    );
    const { user } = renderWithProviders(<CampaignEdit />, {
      permissions: EMAIL_ALL,
      route: "/messaging/campaigns/new",
      path: "/messaging/campaigns/:id",
    });
    expect(
      await screen.findByRole("radio", { name: "SMS (not in your plan)" }),
    ).toBeDisabled();
    // the form is an email one: a subject, no SMS sender
    expect(await screen.findByLabelText("Subject")).toBeInTheDocument();
    expect(screen.queryByRole("combobox", { name: "Send from" })).toBeNull();
    await user.type(screen.getByLabelText("Campaign name"), "Eid mail");
    await user.type(screen.getByLabelText("Subject"), "Eid");
    fireEvent.change(screen.getByLabelText("Message"), {
      target: { value: "Come in." },
    });
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(create.calls).toHaveLength(1));
    expect(create.calls[0].body).toMatchObject({ channel: "EMAIL" });
    await waitFor(() => expect(estimates.calls.length).toBeGreaterThan(0));
    expect(estimates.calls.every((c) => c.body.channel === "EMAIL")).toBe(true);
    expect(senderCalls).toBe(0);
  });

  it("[CO-ECAMP-011] nothing is estimated before the plan is known, so an email-only plan never sends an SMS estimate", async () => {
    server.use(
      http.get(`${API}${endpoints.features}`, async () => {
        await new Promise((r) => setTimeout(r, 900));
        return ok({ features: [EMAIL_FEATURE] } as never);
      }),
    );
    get(endpoints.audiences, []);
    get(endpoints.messageTemplates, []);
    get(endpoints.promotionChoices, []);
    const estimates = captureRequests(
      "post",
      endpoints.campaignsEstimate,
      emailEstimate(),
    );
    renderWithProviders(<CampaignEdit />, {
      permissions: EMAIL_ALL,
      route: "/messaging/campaigns/new",
      path: "/messaging/campaigns/:id",
    });
    // past the 400 ms pause before an estimate, while the plan is still loading
    await new Promise((r) => setTimeout(r, 600));
    expect(estimates.calls).toHaveLength(0);
    expect(
      await screen.findByRole("radio", { name: "SMS (not in your plan)" }),
    ).toBeDisabled();
    await waitFor(() => expect(estimates.calls.length).toBeGreaterThan(0));
    expect(estimates.calls.every((c) => c.body.channel === "EMAIL")).toBe(true);
  });

  it("[CO-ECAMP-003] the estimate of an email campaign says who gets it and that email is not charged: no parts, cost or balance", async () => {
    withEmailPlan();
    arrangeEditor(emailCampaign(), emailEstimate());
    renderWithProviders(<CampaignEdit />, {
      permissions: EMAIL_ALL,
      route: "/messaging/campaigns/7",
      path: "/messaging/campaigns/:id",
    });
    expect(await screen.findByText("42")).toBeInTheDocument();
    expect(
      screen.getByText(/Email is not charged\. 5 customers are left out/),
    ).toBeInTheDocument();
    expect(screen.queryByText("Parts per message")).toBeNull();
    expect(screen.queryByText("Your balance")).toBeNull();
    expect(screen.queryByText("Cost")).toBeNull();
  });

  it("[CO-ECAMP-004] a test email goes to the address typed, with one key per message", async () => {
    withEmailPlan();
    arrangeEditor(emailCampaign(), emailEstimate());
    const test = captureRequests("post", endpoints.campaignTestSend(7), {
      status: "sent",
    });
    const { user } = renderWithProviders(<CampaignEdit />, {
      permissions: EMAIL_ALL,
      route: "/messaging/campaigns/7",
      path: "/messaging/campaigns/:id",
    });
    await screen.findByText("42");
    expect(screen.queryByLabelText("Test phone number")).toBeNull();
    expect(screen.getByRole("button", { name: "Send a test" })).toBeDisabled();
    await user.type(
      screen.getByLabelText("Test email address"),
      "owner@shop.test",
    );
    await user.click(screen.getByRole("button", { name: "Send a test" }));
    await waitFor(() => expect(test.calls).toHaveLength(1));
    expect(test.calls[0].body.email).toBe("owner@shop.test");
    expect(test.calls[0].body.phone).toBeUndefined();
    expect(test.calls[0].body.idempotency_key).toMatch(/[0-9a-f-]{36}/);
    expect(await screen.findByText("Test email sent.")).toBeInTheDocument();
  });

  it('[CO-ECAMP-005] sending an email campaign needs "Send email campaigns"; "Send campaigns" is for SMS only', async () => {
    withEmailPlan();
    arrangeEditor(emailCampaign(), emailEstimate());
    const first = renderWithProviders(<CampaignEdit />, {
      permissions: ALL,
      route: "/messaging/campaigns/7",
      path: "/messaging/campaigns/:id",
    });
    await screen.findByText("42");
    expect(
      screen.queryByRole("button", { name: /Send now|Schedule/ }),
    ).toBeNull();
    first.unmount();
    arrangeEditor(emailCampaign(), emailEstimate());
    renderWithProviders(<CampaignEdit />, {
      permissions: [
        ...ALL.filter((p) => p !== "campaigns.send"),
        "campaigns.send_email",
      ],
      route: "/messaging/campaigns/7",
      path: "/messaging/campaigns/:id",
    });
    expect(
      await screen.findByRole("button", { name: "Send now" }),
    ).toBeInTheDocument();
  });

  it("[CO-ECAMP-006] the list names the channel and offers send actions by channel", async () => {
    withEmailPlan();
    get(endpoints.campaigns, [
      campaign({ id: 1, name: "Text draft" }),
      emailCampaign({ id: 2, name: "Mail draft" }),
    ]);
    renderWithProviders(<Campaigns />, { permissions: ALL });
    const text = (await screen.findByText("Text draft")).closest(
      "tr",
    ) as HTMLElement;
    const mail = screen.getByText("Mail draft").closest("tr") as HTMLElement;
    expect(within(text).getByText("SMS")).toBeInTheDocument();
    expect(within(mail).getByText("Email")).toBeInTheDocument();
    expect(
      within(text).getByRole("button", { name: "Review and send" }),
    ).toBeInTheDocument();
    // ALL holds campaigns.send but not campaigns.send_email
    expect(
      within(mail).queryByRole("button", { name: "Review and send" }),
    ).toBeNull();
  });

  it("[CO-ECAMP-007] the results of an email campaign show bounces and spam reports, no cost, and the address of each person", async () => {
    withEmailPlan();
    arrangeEditor(
      emailCampaign({ status: "COMPLETED", runs: [] }),
      emailEstimate(),
    );
    get(endpoints.campaignReport(7), {
      recipients: 4,
      sent: 4,
      delivered: 3,
      sent_not_delivered: 1,
      failed: 0,
      held_back: 1,
      cost_poisha: 0,
      clicks: 0,
      clickers: 0,
      codes_made: 0,
      codes_redeemed: 0,
      sales_attributed: 0,
      sales_attributed_amount: 0,
      attribution_days: 7,
      bounced: 1,
      complained: 2,
    });
    get(endpoints.campaignRecipients(7), {
      items: [
        {
          id: 1,
          run_id: 1,
          customer_name: "Rima",
          phone: null,
          email: "rima@example.test",
          status: "ACCEPTED",
          error: null,
          message_status: "SENT",
          delivery_status: "DELIVERED",
          charged_poisha: 0,
        },
      ],
      next_cursor: null,
    });
    renderWithProviders(<CampaignEdit />, {
      permissions: EMAIL_ALL,
      route: "/messaging/campaigns/7",
      path: "/messaging/campaigns/:id",
    });
    expect(await screen.findByText("Bounced")).toBeInTheDocument();
    expect(screen.getByText("Reported as spam")).toBeInTheDocument();
    expect(await screen.findByText("rima@example.test")).toBeInTheDocument();
    expect(screen.queryByText("Sent, not delivered (charged)")).toBeNull();
    expect(screen.queryByText("Charged")).toBeNull();
  });
});
