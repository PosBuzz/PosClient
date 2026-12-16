import { screen, waitFor, within } from "@testing-library/react";
import { http } from "msw";
import { describe, expect, it, vi } from "vitest";
import { endpoints } from "../../../api/endpoints";
import { API, fail, ok } from "../../../test/msw/api";
import { captureRequests } from "../../../test/msw/capture";
import { server } from "../../../test/msw/server";
import { renderWithProviders } from "../../../test/render";
import Page from "../index";
import ControlsTab from "../ControlsTab";
import CreditTab from "../CreditTab";
import PricesTab from "../PricesTab";
import ReviewTab from "../ReviewTab";
import SendersTab from "../SendersTab";

const get = (path: string, body: unknown) =>
  server.use(http.get(`${API}${path}`, () => ok(body as never)));
const shops = () =>
  get(endpoints.consumer, [{ id: 7, company_name: "Test Shop" }]);
const chooseShop = async (
  user: ReturnType<typeof renderWithProviders>["user"],
) => {
  await user.click(screen.getByRole("combobox", { name: "Shop" }));
  await user.click(await screen.findByText("Test Shop (#7)"));
};
const price = (route: string, over = {}) => ({
  route,
  pricePoisha: 50,
  platformFeePoisha: 25,
  unitPoisha: 75,
  overridden: false,
  ...over,
});
const sender = (over = {}) => ({
  id: 1,
  sender: "8809600000001",
  masked: false,
  shared: false,
  active: true,
  note: null,
  ...over,
});
const request = (over = {}) => ({
  id: 5,
  consumerId: 7,
  brandName: "MyShop",
  status: "SUBMITTED",
  feePoisha: 0,
  note: null,
  adminNote: null,
  rejectReason: null,
  forwardedAt: null,
  decidedAt: null,
  sender: null,
  createdAt: "2026-11-30T00:00:00Z",
  documents: [
    { kind: "TRADE_LICENCE", url: "https://img.test/a.png", publicId: null },
  ],
  ...over,
});

describe("Admin messaging", () => {
  it("[AD-SMS-010] the page has a tab for credit, prices, sender IDs, review and controls", async () => {
    const errors = vi.spyOn(console, "error");
    shops();
    renderWithProviders(<Page />);
    for (const tab of [
      "Credit",
      "Prices",
      "Sender IDs",
      "Content review",
      "Controls",
    ]) {
      expect(screen.getByRole("tab", { name: tab })).toBeInTheDocument();
    }
    expect(errors).not.toHaveBeenCalled();
  });

  it("[AD-SMS-020] a top-up posts whole poisha with the reference and one idempotency key, shows the balance, statement and audit", async () => {
    shops();
    get(endpoints.messagingBalance(7), {
      channel: "SMS",
      balancePoisha: 20000,
      reservedPoisha: 0,
      lowBalanceThresholdPoisha: 10000,
      low: false,
    });
    get(endpoints.messagingStatement(7), {
      entries: [
        {
          id: "1",
          kind: "TOPUP",
          deltaPoisha: 20000,
          balanceAfterPoisha: 20000,
          reference: "bKash 123",
          note: null,
          messageId: null,
          createdAt: "2026-11-30T00:00:00Z",
        },
      ],
      nextBefore: null,
    });
    get(endpoints.messagingAudit, [
      {
        id: "1",
        actor_admin_id: 2,
        action: "CREDIT",
        consumer_id: 7,
        details: { amount: 20000 },
        created_at: "2026-11-30T00:00:00Z",
      },
    ]);
    const credit = captureRequests("post", endpoints.messagingCredits(7), {
      replayed: false,
      entry: {
        id: "2",
        kind: "TOPUP",
        deltaPoisha: 50000,
        balanceAfterPoisha: 70000,
      },
    });
    const { user } = renderWithProviders(<CreditTab />);
    await chooseShop(user);
    expect(
      await screen.findByText("৳200.00", {
        selector: ".ant-statistic-content-value",
      }),
    ).toBeInTheDocument();
    expect(await screen.findByText("bKash 123")).toBeInTheDocument();
    expect(await screen.findByText("CREDIT")).toBeInTheDocument();
    await user.type(screen.getByLabelText("Amount (৳)"), "500");
    await user.type(screen.getByLabelText("Payment reference"), "bKash 999");
    await user.click(screen.getByRole("button", { name: "Apply" }));
    await screen.findByText("Done. New balance ৳700.00.");
    expect(credit.calls[0].body).toMatchObject({
      kind: "TOPUP",
      amount_poisha: 50000,
      reference: "bKash 999",
    });
    expect(credit.calls[0].body.idempotency_key).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("[AD-SMS-021] a top-up without a reference, or an amount that is not taka, is refused before the server is called; a replay says nothing changed", async () => {
    shops();
    get(endpoints.messagingBalance(7), {
      channel: "SMS",
      balancePoisha: 0,
      reservedPoisha: 0,
      lowBalanceThresholdPoisha: 10000,
      low: true,
    });
    get(endpoints.messagingStatement(7), { entries: [], nextBefore: null });
    get(endpoints.messagingAudit, []);
    const credit = captureRequests("post", endpoints.messagingCredits(7), {
      replayed: true,
      entry: {
        id: "2",
        kind: "ADJUSTMENT",
        deltaPoisha: -100,
        balanceAfterPoisha: 0,
      },
    });
    const { user } = renderWithProviders(<CreditTab />);
    await chooseShop(user);
    await screen.findByText("Statement");
    await user.type(screen.getByLabelText("Amount (৳)"), "12.345");
    await user.click(screen.getByRole("button", { name: "Apply" }));
    expect(
      await screen.findByText(/Enter the amount in taka/),
    ).toBeInTheDocument();
    await user.clear(screen.getByLabelText("Amount (৳)"));
    await user.type(screen.getByLabelText("Amount (৳)"), "5");
    await user.click(screen.getByRole("button", { name: "Apply" }));
    expect(
      await screen.findByText(/A top-up needs the payment reference/),
    ).toBeInTheDocument();
    expect(credit.calls).toHaveLength(0);
    await user.click(screen.getByRole("radio", { name: /Adjustment/ }));
    await user.clear(screen.getByLabelText("Amount (৳)"));
    await user.type(screen.getByLabelText("Amount (৳)"), "-1");
    await user.click(screen.getByRole("button", { name: "Apply" }));
    await screen.findByText("That was already credited. Nothing changed.");
    expect(credit.calls[0].body).toMatchObject({
      kind: "ADJUSTMENT",
      amount_poisha: -100,
    });
  });

  it("[AD-SMS-022] the free-credit run is one button and shows the server's answer or its error", async () => {
    shops();
    const run = captureRequests("post", endpoints.messagingFreeCreditRun, {
      granted: 3,
    });
    const { user } = renderWithProviders(<CreditTab />);
    await user.click(
      screen.getByRole("button", { name: "Run the free credit now" }),
    );
    expect(
      await screen.findByText(/Free credit run finished/),
    ).toBeInTheDocument();
    expect(run.calls).toHaveLength(1);
    server.use(
      http.post(`${API}${endpoints.messagingFreeCreditRun}`, () =>
        fail(500, "Run failed"),
      ),
    );
    await user.click(
      screen.getByRole("button", { name: "Run the free credit now" }),
    );
    expect(await screen.findByText("Run failed")).toBeInTheDocument();
  });

  it("[AD-SMS-030] default prices are edited in taka and saved as whole poisha; a bad amount is refused", async () => {
    shops();
    get(endpoints.messagingPrices, [price("NONMASKED_PROMOTIONAL")]);
    get(endpoints.messagingFees, [{ code: "MASKING_SETUP", amountPoisha: 0 }]);
    const save = captureRequests(
      "put",
      endpoints.messagingPrice("NONMASKED_PROMOTIONAL"),
      {},
    );
    const { user } = renderWithProviders(<PricesTab />);
    const field = await screen.findByLabelText(
      "Non-masked, promotional price (৳)",
    );
    await user.clear(field);
    await user.type(field, "0.55");
    await user.click(
      screen.getByRole("button", { name: "Save Non-masked, promotional" }),
    );
    await screen.findByText("Non-masked, promotional saved.");
    expect(save.calls[0].body).toEqual({
      price_poisha: 55,
      platform_fee_poisha: 25,
    });
    await user.clear(field);
    await user.type(field, "1.234");
    await user.click(
      screen.getByRole("button", { name: "Save Non-masked, promotional" }),
    );
    expect(await screen.findByText(/at most two decimals/)).toBeInTheDocument();
    expect(save.calls).toHaveLength(1);
  });

  it("[AD-SMS-031] a shop's special price can be set and removed, and the masking setup fee saved", async () => {
    shops();
    get(endpoints.messagingPrices, [price("MASKED_PROMOTIONAL")]);
    get(endpoints.messagingShopPrices(7), [
      price("MASKED_PROMOTIONAL", { overridden: true, pricePoisha: 40 }),
    ]);
    get(endpoints.messagingFees, [{ code: "MASKING_SETUP", amountPoisha: 0 }]);
    const remove = captureRequests(
      "delete",
      endpoints.messagingShopPrice(7, "MASKED_PROMOTIONAL"),
      {},
    );
    const fee = captureRequests(
      "put",
      endpoints.messagingFee("MASKING_SETUP"),
      {},
    );
    const { user } = renderWithProviders(<PricesTab />);
    await chooseShop(user);
    expect(await screen.findByText("special")).toBeInTheDocument();
    await user.click(
      screen.getByRole("button", { name: "Reset Masked, promotional" }),
    );
    await waitFor(() => expect(remove.calls).toHaveLength(1));
    const feeField = await screen.findByLabelText("MASKING_SETUP fee (৳)");
    await user.clear(feeField);
    await user.type(feeField, "250");
    await user.click(
      screen.getByRole("button", { name: "Save MASKING_SETUP fee" }),
    );
    await waitFor(() => expect(fee.calls).toHaveLength(1));
    expect(fee.calls[0].body).toEqual({ amount_poisha: 25000 });
    await user.clear(feeField);
    await user.type(feeField, "x");
    await user.click(
      screen.getByRole("button", { name: "Save MASKING_SETUP fee" }),
    );
    expect(await screen.findByText(/at most two decimals/)).toBeInTheDocument();
  });

  it("[AD-SMS-040] sender IDs can be added and switched off, and assigned to and removed from a shop", async () => {
    shops();
    get(endpoints.messagingSenderIds, [
      sender(),
      sender({ id: 2, sender: "SHARED", shared: true }),
    ]);
    get(endpoints.messagingShopSenderIds(7), [
      {
        ...sender(),
        assigned: true,
        defaultTransactional: true,
        defaultPromotional: false,
      },
    ]);
    get(endpoints.messagingMaskingRequests, []);
    const create = captureRequests("post", endpoints.messagingSenderIds, {});
    const toggle = captureRequests("patch", endpoints.messagingSenderId(1), {});
    const assign = captureRequests(
      "post",
      endpoints.messagingShopSenderIds(7),
      {},
    );
    const unassign = captureRequests(
      "delete",
      endpoints.messagingShopSenderId(7, 1),
      {},
    );
    const { user } = renderWithProviders(<SendersTab />);
    await user.type(await screen.findByLabelText("New sender ID"), "Acme");
    await user.click(
      screen.getByRole("checkbox", { name: "Brand name (masked)" }),
    );
    await user.click(screen.getByRole("button", { name: "Add" }));
    await waitFor(() => expect(create.calls).toHaveLength(1));
    expect(create.calls[0].body).toEqual({
      sender: "Acme",
      masked: true,
      shared: false,
    });
    await user.click(
      screen.getByRole("switch", { name: "Active 8809600000001" }),
    );
    await waitFor(() =>
      expect(toggle.calls[0]?.body).toEqual({ active: false }),
    );
    const shop = within(
      screen.getByText("Assign to a shop").closest(".ant-card") as HTMLElement,
    );
    await user.click(shop.getByRole("combobox", { name: "Shop" }));
    await user.click(await screen.findByText("Test Shop (#7)"));
    await user.click(
      await shop.findByRole("combobox", { name: "Sender to assign" }),
    );
    await user.click(await screen.findByTitle("8809600000001"));
    await user.click(
      shop.getByRole("checkbox", { name: "Default for promotional" }),
    );
    await user.click(shop.getByRole("button", { name: "Assign" }));
    await waitFor(() => expect(assign.calls).toHaveLength(1));
    expect(assign.calls[0].body).toEqual({
      sender_id: 1,
      default_transactional: false,
      default_promotional: true,
    });
    await user.click(
      await shop.findByRole("button", { name: "Remove 8809600000001" }),
    );
    await waitFor(() => expect(unassign.calls).toHaveLength(1));
  });

  it("[AD-SMS-041] a masking request is forwarded, approved with defaults, or rejected with a reason", async () => {
    get(endpoints.messagingSenderIds, []);
    server.use(
      http.get(`${API}${endpoints.messagingMaskingRequests}`, () =>
        ok([
          request(),
          request({ id: 6, brandName: "Other", status: "FORWARDED" }),
          request({ id: 8, brandName: "Done", status: "APPROVED" }),
        ] as never),
      ),
    );
    const forward = captureRequests(
      "post",
      endpoints.messagingMaskingForward(5),
      {},
    );
    const approve = captureRequests(
      "post",
      endpoints.messagingMaskingApprove(6),
      {},
    );
    const reject = captureRequests(
      "post",
      endpoints.messagingMaskingReject(5),
      {},
    );
    const { user } = renderWithProviders(<SendersTab />);
    expect(
      (await screen.findAllByRole("link", { name: "TRADE_LICENCE" }))[0],
    ).toHaveAttribute("href", "https://img.test/a.png");
    expect(screen.queryByRole("button", { name: "Forward Other" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Approve Done" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Forward MyShop" }));
    let dialog = await screen.findByRole("dialog");
    await user.type(within(dialog).getByLabelText("Note"), "sent by email");
    await user.click(within(dialog).getByRole("button", { name: "Confirm" }));
    await waitFor(() => expect(forward.calls).toHaveLength(1));
    expect(forward.calls[0].body).toEqual({ note: "sent by email" });
    await user.click(screen.getByRole("button", { name: "Approve Other" }));
    dialog = await screen.findByRole("dialog");
    await user.click(
      within(dialog).getByRole("checkbox", { name: "Default for promotional" }),
    );
    await user.click(within(dialog).getByRole("button", { name: "Confirm" }));
    await waitFor(() => expect(approve.calls).toHaveLength(1));
    expect(approve.calls[0].body).toEqual({
      default_transactional: false,
      default_promotional: true,
    });
    await user.click(screen.getByRole("button", { name: "Reject MyShop" }));
    dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Confirm" }));
    expect(
      await within(dialog).findByText("Give a reason"),
    ).toBeInTheDocument();
    expect(reject.calls).toHaveLength(0);
    await user.type(
      within(dialog).getByLabelText("Reason"),
      "Documents unreadable",
    );
    await user.click(within(dialog).getByRole("button", { name: "Confirm" }));
    await waitFor(() => expect(reject.calls).toHaveLength(1));
    expect(reject.calls[0].body).toEqual({ reason: "Documents unreadable" });
  });

  it("[AD-SMS-050] held messages can be approved or rejected with a reason, and keywords added and switched off", async () => {
    get(endpoints.messagingFlagged, [
      {
        id: "m1",
        consumerId: 7,
        to: "8801712345678",
        body: "Win the lottery",
        type: "P",
        status: "FLAGGED",
        label: "Held",
        flagCategory: "gambling",
        flagKeyword: "lottery",
        segments: 1,
        route: null,
        senderId: null,
        purpose: null,
        encoding: null,
        deliveryStatus: null,
        chargedPoisha: null,
        error: null,
        createdAt: "2026-11-30T00:00:00Z",
        sentAt: null,
        deliveredAt: null,
      },
    ]);
    get(endpoints.messagingKeywords, [
      {
        id: 3,
        keyword: "casino",
        category: "gambling",
        active: true,
        created_at: "2026-11-01T00:00:00Z",
      },
    ]);
    const approve = captureRequests(
      "post",
      endpoints.messagingFlaggedApprove("m1"),
      {},
    );
    const reject = captureRequests(
      "post",
      endpoints.messagingFlaggedReject("m1"),
      {},
    );
    const add = captureRequests("post", endpoints.messagingKeywords, {});
    const toggle = captureRequests("patch", endpoints.messagingKeyword(3), {});
    const { user } = renderWithProviders(<ReviewTab />);
    expect(await screen.findByText("Win the lottery")).toBeInTheDocument();
    expect(screen.getByText("gambling: lottery")).toBeInTheDocument();
    await user.click(
      screen.getByRole("button", { name: "Approve message m1" }),
    );
    await waitFor(() => expect(approve.calls).toHaveLength(1));
    await user.click(screen.getByRole("button", { name: "Reject message m1" }));
    const dialog = await screen.findByRole("dialog");
    await user.type(within(dialog).getByLabelText("Reason"), "gambling");
    await user.click(within(dialog).getByRole("button", { name: "Reject" }));
    await waitFor(() => expect(reject.calls).toHaveLength(1));
    expect(reject.calls[0].body).toEqual({ reason: "gambling" });
    await user.type(screen.getByLabelText("Keyword"), "bet");
    await user.type(screen.getByLabelText("Category"), "gambling");
    await user.click(screen.getByRole("button", { name: "Add" }));
    await waitFor(() => expect(add.calls).toHaveLength(1));
    expect(add.calls[0].body).toEqual({ keyword: "bet", category: "gambling" });
    await user.click(screen.getByRole("switch", { name: "Active casino" }));
    await waitFor(() =>
      expect(toggle.calls[0]?.body).toEqual({ active: false }),
    );
  });

  it("[AD-SMS-051] an empty review queue says so", async () => {
    get(endpoints.messagingFlagged, []);
    get(endpoints.messagingKeywords, []);
    renderWithProviders(<ReviewTab />);
    expect(
      await screen.findByText("Nothing is waiting for review"),
    ).toBeInTheDocument();
  });

  const controlsSeed = () => {
    shops();
    get(endpoints.messagingControls, {
      promotionalPaused: false,
      transactionalPaused: false,
      reason: null,
    });
    get(endpoints.messagingWindow, {
      enabled: false,
      startMinute: 540,
      endMinute: 1200,
    });
    get(endpoints.messagingProviderBalance, {
      configured: true,
      balance: { balancePoisha: 500000, expiresAt: "2027-01-01T00:00:00Z" },
    });
    get(endpoints.messagingMasterMonitor, {
      snapshot: {
        id: 1,
        checked_at: "2026-11-30T05:00:00Z",
        master_balance_poisha: 500000,
        master_expires_at: null,
        shops_total_poisha: 600000,
        alerts: ["Shops hold more than the operator balance"],
      },
    });
  };

  it("[AD-SMS-060] the global promo pause and the transactional pause each save with the reason, and the pause is shown", async () => {
    controlsSeed();
    server.use(
      http.get(`${API}${endpoints.messagingControls}`, () =>
        ok({
          promotionalPaused: true,
          transactionalPaused: false,
          reason: "Eid review",
        }),
      ),
    );
    const save = captureRequests("patch", endpoints.messagingControls, {});
    const { user } = renderWithProviders(<ControlsTab />);
    expect(await screen.findByText("Paused: Eid review")).toBeInTheDocument();
    await user.type(screen.getByLabelText("Reason for the pause"), "audit");
    await user.click(
      screen.getByRole("switch", { name: "Pause all transactional SMS" }),
    );
    await waitFor(() => expect(save.calls).toHaveLength(1));
    expect(save.calls[0].body).toEqual({
      transactional_paused: true,
      reason: "audit",
    });
    await user.click(
      screen.getByRole("switch", { name: "Pause all promotional SMS" }),
    );
    await waitFor(() => expect(save.calls).toHaveLength(2));
    expect(save.calls[1].body).toMatchObject({ promotional_paused: false });
  });

  it("[AD-SMS-061] one shop can be paused with a reason", async () => {
    controlsSeed();
    get(endpoints.messagingShopControl(7), { paused: false, reason: null });
    const save = captureRequests(
      "patch",
      endpoints.messagingShopControl(7),
      {},
    );
    const { user } = renderWithProviders(<ControlsTab />);
    await chooseShop(user);
    await user.type(
      await screen.findByLabelText("Reason for pausing the shop"),
      "spam reports",
    );
    await user.click(screen.getByRole("switch", { name: "Pause this shop" }));
    await waitFor(() => expect(save.calls).toHaveLength(1));
    expect(save.calls[0].body).toEqual({
      paused: true,
      reason: "spam reports",
    });
  });

  it("[AD-SMS-062] the sending window is switched on and its times saved as minutes after midnight; bad times are refused", async () => {
    controlsSeed();
    const save = captureRequests("patch", endpoints.messagingWindow, {});
    const { user } = renderWithProviders(<ControlsTab />);
    const start = await screen.findByLabelText("Window starts (HH:MM)");
    await waitFor(() => expect(start).toHaveValue("09:00"));
    expect(screen.getByLabelText("Window ends (HH:MM)")).toHaveValue("20:00");
    await user.click(
      screen.getByRole("switch", { name: "Use a sending window" }),
    );
    await waitFor(() => expect(save.calls[0]?.body).toEqual({ enabled: true }));
    await user.clear(start);
    await user.type(start, "08:30");
    await user.click(screen.getByRole("button", { name: "Save times" }));
    await waitFor(() => expect(save.calls).toHaveLength(2));
    expect(save.calls[1].body).toEqual({ start_minute: 510, end_minute: 1200 });
    await user.clear(start);
    await user.type(start, "21:00");
    await user.click(screen.getByRole("button", { name: "Save times" }));
    expect(await screen.findByText(/Use times like 09:00/)).toBeInTheDocument();
    expect(save.calls).toHaveLength(2);
  });

  it("[AD-SMS-063] the master balance, shop total and monitor alerts show, and the checks run on demand", async () => {
    controlsSeed();
    const run = captureRequests(
      "post",
      endpoints.messagingMasterMonitorRun,
      {},
    );
    const verify = captureRequests("post", endpoints.messagingLedgerVerify, {
      mismatches: [],
    });
    const delivery = captureRequests("post", endpoints.messagingDeliveryRun, {
      swept: 0,
      polled: 4,
      delivered: 3,
      undelivered: 1,
      confirmed: 0,
      released: 0,
      deferred: 0,
    });
    const { user } = renderWithProviders(<ControlsTab />);
    expect(await screen.findByText("৳5000.00")).toBeInTheDocument();
    expect(screen.getByText("৳6000.00")).toBeInTheDocument();
    expect(
      screen.getByText("Shops hold more than the operator balance"),
    ).toBeInTheDocument();
    await user.click(
      screen.getByRole("button", { name: "Check the balance now" }),
    );
    await waitFor(() => expect(run.calls).toHaveLength(1));
    await user.click(
      screen.getByRole("button", { name: "Check every shop ledger" }),
    );
    expect(
      await screen.findByText("Every shop balance matches its ledger."),
    ).toBeInTheDocument();
    expect(verify.calls).toHaveLength(1);
    await user.click(
      screen.getByRole("button", { name: "Run a delivery-report round" }),
    );
    expect(
      await screen.findByText(
        "Delivery round: 4 checked, 3 delivered, 1 not delivered.",
      ),
    ).toBeInTheDocument();
    expect(delivery.calls).toHaveLength(1);
  });

  it("[AD-SMS-064] a ledger mismatch is reported, and with no provider the monitor says so", async () => {
    shops();
    get(endpoints.messagingControls, {
      promotionalPaused: false,
      transactionalPaused: false,
      reason: null,
    });
    get(endpoints.messagingWindow, {
      enabled: true,
      startMinute: 540,
      endMinute: 1200,
    });
    get(endpoints.messagingProviderBalance, {
      configured: false,
      balance: null,
    });
    get(endpoints.messagingMasterMonitor, { snapshot: null });
    captureRequests("post", endpoints.messagingLedgerVerify, {
      mismatches: [
        {
          consumer_id: 7,
          channel: "SMS",
          balance_poisha: 1,
          reserved_poisha: 0,
          ledger_balance: 2,
          ledger_reserved: 0,
        },
      ],
    });
    const { user } = renderWithProviders(<ControlsTab />);
    expect(await screen.findByText("No provider set up")).toBeInTheDocument();
    expect(screen.getByText("Not checked yet")).toBeInTheDocument();
    await user.click(
      screen.getByRole("button", { name: "Check every shop ledger" }),
    );
    expect(
      await screen.findByText("1 shop balance(s) do not match the ledger."),
    ).toBeInTheDocument();
  });
});
