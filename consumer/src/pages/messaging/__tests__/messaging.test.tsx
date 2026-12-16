import { screen, waitFor, within } from "@testing-library/react";
import { http } from "msw";
import { describe, expect, it, vi } from "vitest";
import { endpoints } from "../../../api/endpoints";
import { API, fail, ok } from "../../../test/msw/api";
import { captureRequests } from "../../../test/msw/capture";
import { server } from "../../../test/msw/server";
import { renderWithProviders } from "../../../test/render";
import Credit from "../index";
import MessageLog from "../log";
import SendSms, { describeResult } from "../send";
import SenderIds from "../sender-ids";
import Settings from "../settings";

const ALL = [
  "messaging.view",
  "messaging.send",
  "messaging.billing",
  "messaging.settings",
];
const balance = (over = {}) => ({
  channel: "SMS",
  balancePoisha: 50000,
  reservedPoisha: 0,
  lowBalanceThresholdPoisha: 10000,
  low: false,
  ...over,
});
const last = <T,>(items: T[]) => items[items.length - 1];
const get = (path: string, body: unknown) =>
  server.use(http.get(`${API}${path}`, () => ok(body as never)));
const message = (over = {}) => ({
  id: "1",
  consumerId: 1,
  to: "8801712345678",
  senderId: "PosBuzz",
  type: "P",
  route: "NONMASKED_PROMOTIONAL",
  purpose: "one_off",
  body: "Hello",
  encoding: "GSM-7",
  segments: 1,
  status: "SENT",
  deliveryStatus: "DELIVERED",
  label: "Delivered",
  chargedPoisha: 75,
  error: null,
  createdAt: "2026-11-30T08:00:00.000Z",
  sentAt: null,
  deliveredAt: null,
  ...over,
});

describe("Messaging screens", () => {
  it("[CO-SMS-020] the credit page shows the balance, prices and, with billing, the history with a load-more", async () => {
    const errors = vi.spyOn(console, "error");
    get(endpoints.smsBalance, balance());
    get(endpoints.smsStats, [
      {
        day: "2026-11-02",
        route: "NONMASKED_PROMOTIONAL",
        messages: 3,
        segments: 3,
        chargedPoisha: 225,
        sent: 3,
        delivered: 2,
        undelivered: 1,
        failed: 0,
        noBalance: 0,
        heldByRules: 0,
      },
      {
        day: "2026-11-03",
        route: "NONMASKED_PROMOTIONAL",
        messages: 2,
        segments: 2,
        chargedPoisha: 150,
        sent: 2,
        delivered: 2,
        undelivered: 0,
        failed: 0,
        noBalance: 0,
        heldByRules: 0,
      },
    ]);
    get(endpoints.smsPrices, [
      {
        route: "NONMASKED_PROMOTIONAL",
        pricePoisha: 50,
        platformFeePoisha: 25,
        unitPoisha: 75,
        overridden: true,
      },
    ]);
    server.use(
      http.get(`${API}${endpoints.smsStatement}`, ({ request }) =>
        ok(
          new URL(request.url).searchParams.get("before")
            ? {
                entries: [
                  {
                    id: "1",
                    kind: "TOP_UP",
                    deltaPoisha: 50000,
                    balanceAfterPoisha: 50000,
                    reference: null,
                    note: "first",
                    messageId: null,
                    createdAt: "2026-11-01T00:00:00Z",
                  },
                ],
                nextBefore: null,
              }
            : {
                entries: [
                  {
                    id: "2",
                    kind: "SEND_CONFIRM",
                    deltaPoisha: -75,
                    balanceAfterPoisha: 49925,
                    reference: null,
                    note: null,
                    messageId: "m",
                    createdAt: "2026-11-02T00:00:00Z",
                  },
                ],
                nextBefore: "2",
              },
        ),
      ),
    );
    const { user } = renderWithProviders(<Credit />, { permissions: ALL });
    expect(await screen.findByText("৳500.00")).toBeInTheDocument();
    expect(await screen.findAllByText("Number, promotional")).toHaveLength(2);
    expect(await screen.findByText("৳3.75")).toBeInTheDocument();
    expect(screen.getByText("Special price")).toBeInTheDocument();
    expect(await screen.findByText("-৳0.75")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Load more" }));
    expect(await screen.findByText("+৳500.00")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
    expect(errors).not.toHaveBeenCalled();
  });

  it("[CO-SMS-021] without messaging.billing the credit history is not requested, and a low balance shows the banner; at zero it says nothing is sent", async () => {
    get(endpoints.smsBalance, balance({ balancePoisha: 0, low: true }));
    get(endpoints.smsPrices, []);
    get(endpoints.smsStats, []);
    let statementCalls = 0;
    server.use(
      http.get(`${API}${endpoints.smsStatement}`, () => {
        statementCalls++;
        return ok({ entries: [], nextBefore: null });
      }),
    );
    renderWithProviders(<Credit />, { permissions: ["messaging.view"] });
    expect(
      await screen.findByText(/credit is finished\. No message is sent/),
    ).toBeInTheDocument();
    expect(screen.queryByText("Credit history")).toBeNull();
    expect(statementCalls).toBe(0);
  });

  it("[CO-SMS-022] a low (not empty) balance warns with the amount left", async () => {
    get(endpoints.smsBalance, balance({ balancePoisha: 4000, low: true }));
    get(endpoints.smsPrices, []);
    get(endpoints.smsStats, []);
    renderWithProviders(<Credit />, { permissions: ["messaging.view"] });
    expect(
      await screen.findByText(/credit is low: ৳40.00 left/),
    ).toBeInTheDocument();
  });

  it("[CO-SMS-023] the credit page shows the server's error when the balance cannot load", async () => {
    server.use(
      http.get(`${API}${endpoints.smsBalance}`, () =>
        fail(500, "Balance is down"),
      ),
    );
    get(endpoints.smsPrices, []);
    get(endpoints.smsStats, []);
    renderWithProviders(<Credit />, { permissions: ["messaging.view"] });
    expect(await screen.findByText("Balance is down")).toBeInTheDocument();
  });

  it("[CO-SMS-030] send shows a live part counter and the server's cost, then posts the message with an idempotency key and clears the form", async () => {
    get(endpoints.smsBalance, balance());
    get(endpoints.smsSenderIds, [
      {
        id: 1,
        sender: "8809612345678",
        masked: false,
        shared: true,
        active: true,
        note: null,
        assigned: true,
        defaultTransactional: true,
        defaultPromotional: true,
      },
      {
        id: 2,
        sender: "MyShop",
        masked: true,
        shared: false,
        active: true,
        note: null,
        assigned: true,
        defaultTransactional: false,
        defaultPromotional: false,
      },
    ]);
    const quote = captureRequests("post", endpoints.smsQuote, {
      encoding: "UCS-2",
      units: 3,
      segments: 1,
      perSegment: 70,
      route: "MASKED_PROMOTIONAL",
      unitPoisha: 120,
      totalPoisha: 120,
      warnings: [],
    });
    const send = captureRequests("post", endpoints.smsSend, {
      status: "accepted",
      message_id: "m1",
      message_status: "QUEUED",
    });
    const { user } = renderWithProviders(<SendSms />, { permissions: ALL });
    await user.type(screen.getByLabelText("Phone number"), "01712345678");
    await user.type(screen.getByLabelText("Message"), "আপনি");
    expect(
      screen.getByText(/4 characters, 1 part \(UCS-2, 70 per part\)/),
    ).toBeInTheDocument();
    expect(
      await screen.findByText(/Cost: ৳1.20 \(1 part × ৳1.20\)/),
    ).toBeInTheDocument();
    expect(last(quote.calls).body).toMatchObject({
      body: "আপনি",
      masked: false,
    });
    await user.click(screen.getByRole("combobox", { name: "Send from" }));
    await user.click(await screen.findByText("MyShop (brand name)"));
    await waitFor(() => expect(last(quote.calls).body.masked).toBe(true));
    await user.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByText(/Message queued/)).toBeInTheDocument();
    expect(send.calls).toHaveLength(1);
    expect(send.calls[0].body).toMatchObject({
      to: "01712345678",
      body: "আপনি",
      sender_id: "MyShop",
    });
    expect(send.calls[0].body.idempotency_key).toMatch(/^[0-9a-f-]{36}$/);
    expect(screen.getByLabelText("Message")).toHaveValue("");
  });

  it("[CO-SMS-031] send validates the number before calling the server", async () => {
    get(endpoints.smsBalance, balance());
    get(endpoints.smsSenderIds, []);
    captureRequests("post", endpoints.smsQuote, {
      encoding: "GSM-7",
      units: 2,
      segments: 1,
      perSegment: 160,
      route: "NONMASKED_PROMOTIONAL",
      unitPoisha: 75,
      totalPoisha: 75,
      warnings: [],
    });
    const send = captureRequests("post", endpoints.smsSend, {});
    const { user } = renderWithProviders(<SendSms />, { permissions: ALL });
    await user.type(screen.getByLabelText("Phone number"), "12345");
    await user.type(screen.getByLabelText("Message"), "hi");
    await user.click(screen.getByRole("button", { name: "Send" }));
    expect(
      await screen.findByText(/Use a Bangladeshi mobile number/),
    ).toBeInTheDocument();
    expect(send.calls).toHaveLength(0);
  });

  it("[CO-SMS-032] with no balance the shop reads 'Not sent: no balance' and how much more it needs, and the text stays", async () => {
    get(endpoints.smsBalance, balance({ balancePoisha: 0, low: true }));
    get(endpoints.smsSenderIds, []);
    captureRequests("post", endpoints.smsQuote, {
      encoding: "GSM-7",
      units: 2,
      segments: 1,
      perSegment: 160,
      route: "NONMASKED_PROMOTIONAL",
      unitPoisha: 75,
      totalPoisha: 75,
      warnings: ["Write promotional text in Bangla"],
    });
    captureRequests("post", endpoints.smsSend, {
      status: "no_balance",
      message_id: "m",
      needed_poisha: 75,
      available_poisha: 25,
    });
    const { user } = renderWithProviders(<SendSms />, { permissions: ALL });
    await user.type(screen.getByLabelText("Phone number"), "01712345678");
    await user.type(screen.getByLabelText("Message"), "hi");
    expect(
      await screen.findByText("Write promotional text in Bangla"),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Send" }));
    expect(
      await screen.findByText("Not sent: no balance. You need ৳0.50 more."),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("Message")).toHaveValue("hi");
  });

  it("[CO-SMS-033] a server refusal is shown as text", async () => {
    get(endpoints.smsBalance, balance());
    get(endpoints.smsSenderIds, []);
    captureRequests("post", endpoints.smsQuote, {
      encoding: "GSM-7",
      units: 2,
      segments: 1,
      perSegment: 160,
      route: "NONMASKED_PROMOTIONAL",
      unitPoisha: 75,
      totalPoisha: 75,
      warnings: [],
    });
    server.use(
      http.post(`${API}${endpoints.smsSend}`, () =>
        fail(403, "That sender ID is not assigned to your shop."),
      ),
    );
    const { user } = renderWithProviders(<SendSms />, { permissions: ALL });
    await user.type(screen.getByLabelText("Phone number"), "01712345678");
    await user.type(screen.getByLabelText("Message"), "hi");
    await user.click(screen.getByRole("button", { name: "Send" }));
    expect(
      await screen.findByText("That sender ID is not assigned to your shop."),
    ).toBeInTheDocument();
  });

  it("[CO-SMS-034] every send outcome has plain words", () => {
    const base = { message_id: "m", message_status: "QUEUED" as const };
    expect(describeResult({ ...base, status: "opted_out" }).text).toMatch(
      /opted out/,
    );
    expect(describeResult({ ...base, status: "capped" }).text).toMatch(
      /weekly/,
    );
    expect(describeResult({ ...base, status: "flagged" }).type).toBe("warning");
    expect(describeResult({ ...base, status: "duplicate" }).text).toMatch(
      /already sent/,
    );
    expect(describeResult({ ...base, status: "accepted" }).type).toBe(
      "success",
    );
  });

  it("[CO-SMS-040] the log shows the server's status words, filters by number and status, and loads more", async () => {
    get(endpoints.smsBalance, balance());
    const seen: string[] = [];
    server.use(
      http.get(`${API}${endpoints.smsMessages}`, ({ request }) => {
        const q = new URL(request.url).searchParams;
        seen.push(q.toString());
        if (q.get("before")) {
          return ok({
            messages: [
              message({
                id: "0",
                label: "Rejected (refunded)",
                status: "REJECTED",
                deliveryStatus: null,
                chargedPoisha: null,
              }),
            ],
            nextBefore: null,
          });
        }
        if (q.get("to") === "01712") {
          return ok({
            messages: [
              message({
                id: "9",
                label: "Not sent: no balance",
                status: "NO_BALANCE",
                deliveryStatus: null,
                chargedPoisha: null,
              }),
            ],
            nextBefore: null,
          });
        }
        return ok({
          messages: [
            message({
              label: "Sent, not delivered (charged)",
              deliveryStatus: "UNDELIVERED",
            }),
            message({ id: "5", label: "Delivered" }),
          ],
          nextBefore: "5",
        });
      }),
    );
    const { user } = renderWithProviders(<MessageLog />, { permissions: ALL });
    expect(
      await screen.findByText("Sent, not delivered (charged)"),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Load more" }));
    expect(await screen.findByText("Rejected (refunded)")).toBeInTheDocument();
    await user.type(screen.getByLabelText("Search by number"), "01712{Enter}");
    expect(await screen.findByText("Not sent: no balance")).toBeInTheDocument();
    expect(screen.queryByText("Delivered")).toBeNull();
    await user.click(screen.getByRole("combobox", { name: "Status" }));
    await user.click(await screen.findByText("Not sent: paused"));
    await waitFor(() =>
      expect(seen.some((s) => s.includes("status=BLOCKED"))).toBe(true),
    );
    await user.clear(screen.getByLabelText("Search by number"));
    await waitFor(() => expect(last(seen)).not.toContain("to="));
  });

  it("[CO-SMS-041] the log filters by delivery, type and dates, shows an empty state and a load error", async () => {
    get(endpoints.smsBalance, balance());
    const seen: string[] = [];
    server.use(
      http.get(`${API}${endpoints.smsMessages}`, ({ request }) => {
        seen.push(new URL(request.url).search);
        return ok({ messages: [], nextBefore: null });
      }),
    );
    const { user } = renderWithProviders(<MessageLog />, { permissions: ALL });
    expect(await screen.findByText("No messages yet")).toBeInTheDocument();
    await user.click(screen.getByRole("combobox", { name: "Delivery" }));
    await user.click(await screen.findByText("Delivery unknown"));
    await user.click(screen.getByRole("combobox", { name: "Type" }));
    await user.click(await screen.findByText("Promotional"));
    await user.type(screen.getByLabelText("From date"), "2026-11-01");
    await user.type(screen.getByLabelText("Until date"), "2026-11-30");
    await waitFor(() => {
      const latest = last(seen);
      expect(latest).toContain("delivery=UNKNOWN");
      expect(latest).toContain("type=P");
      expect(latest).toContain("from=2026-11-01");
      expect(latest).toContain("until=2026-11-30");
    });
  });

  it("[CO-SMS-042] the log shows the server's error", async () => {
    get(endpoints.smsBalance, balance());
    server.use(
      http.get(`${API}${endpoints.smsMessages}`, () =>
        fail(500, "Log is down"),
      ),
    );
    renderWithProviders(<MessageLog />, { permissions: ALL });
    expect(await screen.findByText("Log is down")).toBeInTheDocument();
  });

  it("[CO-SMS-050] sender IDs lists the assigned ones and the masking requests with a cancel for open ones", async () => {
    get(endpoints.smsBalance, balance());
    get(endpoints.smsSenderIds, [
      {
        id: 1,
        sender: "8809612345678",
        masked: false,
        shared: true,
        active: true,
        note: null,
        assigned: true,
        defaultTransactional: true,
        defaultPromotional: true,
      },
      {
        id: 3,
        sender: "Other",
        masked: true,
        shared: false,
        active: true,
        note: null,
        assigned: false,
        defaultTransactional: false,
        defaultPromotional: false,
      },
    ]);
    get(endpoints.smsMaskingRequests, [
      {
        id: 7,
        consumerId: 1,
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
        documents: [],
      },
      {
        id: 6,
        consumerId: 1,
        brandName: "Old",
        status: "REJECTED",
        feePoisha: 5000,
        note: null,
        adminNote: null,
        rejectReason: "Blurry",
        forwardedAt: null,
        decidedAt: null,
        sender: null,
        createdAt: "2026-11-20T00:00:00Z",
        documents: [],
      },
    ]);
    const cancel = captureRequests(
      "post",
      endpoints.smsCancelMaskingRequest(7),
      {},
    );
    const { user } = renderWithProviders(<SenderIds />, { permissions: ALL });
    expect(await screen.findByText("8809612345678")).toBeInTheDocument();
    expect(screen.queryByText("Other")).toBeNull();
    expect(await screen.findByText("Rejected: Blurry")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: /^Cancel / })).toHaveLength(1);
    await user.click(screen.getByRole("button", { name: "Cancel MyShop" }));
    await waitFor(() => expect(cancel.calls).toHaveLength(1));
  });

  it("[CO-SMS-051] a masking request needs all four documents, uploads each with a signature and posts their URLs", async () => {
    get(endpoints.smsBalance, balance());
    get(endpoints.smsSenderIds, []);
    get(endpoints.smsMaskingRequests, []);
    const signatures = captureRequests("post", endpoints.uploadSignature, {
      upload_url: "http://upload.test/up",
      cloud_name: "c",
      api_key: "k",
      timestamp: 1,
      signature: "s",
      folder: "f",
      allowed_formats: "jpg,png,webp",
      max_bytes: 3145728,
      expires_at: 9,
    });
    let n = 0;
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async () => {
        n++;
        return new Response(
          JSON.stringify({
            secure_url: `https://img.test/${n}.png`,
            url: "u",
            public_id: `p${n}`,
          }),
          { status: 200 },
        );
      });
    const submit = captureRequests("post", endpoints.smsMaskingRequests, {
      id: 1,
    });
    const { user } = renderWithProviders(<SenderIds />, { permissions: ALL });
    await user.click(
      await screen.findByRole("button", { name: "Request a brand name" }),
    );
    const dialog = await screen.findByRole("dialog");
    const ok_ = within(dialog).getByRole("button", { name: "Send request" });
    expect(ok_).toBeDisabled();
    await user.type(within(dialog).getByLabelText("Brand name"), "MyShop");
    for (const label of [
      "Trade licence",
      "NID or passport of the signatory",
      "BIN or TIN",
      "Signed form",
    ]) {
      await user.upload(
        within(dialog).getByLabelText(label),
        new File(["x"], `${label}.png`, { type: "image/png" }),
      );
    }
    await waitFor(() => expect(ok_).toBeEnabled());
    await user.click(ok_);
    await waitFor(() => expect(submit.calls).toHaveLength(1));
    expect(signatures.calls[0].body).toEqual({ purpose: "masking_document" });
    expect(submit.calls[0].body.brand_name).toBe("MyShop");
    expect(
      submit.calls[0].body.documents.map((d: { kind: string }) => d.kind),
    ).toEqual(["TRADE_LICENCE", "NID_PASSPORT", "BIN_TIN", "SIGNED_FORM"]);
    expect(submit.calls[0].body.documents[0]).toMatchObject({
      url: "https://img.test/1.png",
      public_id: "p1",
    });
    fetchSpy.mockRestore();
  });

  it("[CO-SMS-052] a failed document upload shows why, and without messaging.settings there is no request button", async () => {
    get(endpoints.smsBalance, balance());
    get(endpoints.smsSenderIds, []);
    get(endpoints.smsMaskingRequests, []);
    captureRequests("post", endpoints.uploadSignature, {
      upload_url: "http://upload.test/up",
      cloud_name: "c",
      api_key: "k",
      timestamp: 1,
      signature: "s",
      folder: "f",
      allowed_formats: "jpg",
      max_bytes: 3145728,
      expires_at: 9,
    });
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ error: { message: "Bad file" } }), {
        status: 400,
      }),
    );
    const { user, unmount } = renderWithProviders(<SenderIds />, {
      permissions: ALL,
    });
    await user.click(
      await screen.findByRole("button", { name: "Request a brand name" }),
    );
    const dialog = await screen.findByRole("dialog");
    await user.upload(
      within(dialog).getByLabelText("Trade licence"),
      new File(["x"], "a.png", { type: "image/png" }),
    );
    expect(await within(dialog).findByText("Bad file")).toBeInTheDocument();
    fetchSpy.mockRestore();
    unmount();
    renderWithProviders(<SenderIds />, { permissions: ["messaging.view"] });
    await screen.findByText("Brand name requests");
    expect(
      screen.queryByRole("button", { name: "Request a brand name" }),
    ).toBeNull();
  });

  it("[CO-SMS-060] settings saves the low-balance threshold as whole poisha and refuses a bad amount", async () => {
    get(endpoints.smsBalance, balance());
    get(endpoints.smsComplianceSettings, {
      promoCapPerWeek: 2,
      customCap: null,
      optOutFooter: false,
    });
    get(endpoints.smsOptOuts, { entries: [], nextBefore: null });
    const save = captureRequests("patch", endpoints.smsSettings, balance());
    const { user } = renderWithProviders(<Settings />, { permissions: ALL });
    const field = await screen.findByLabelText("Alert me below (৳)");
    expect(field).toHaveValue("100");
    await user.clear(field);
    await user.type(field, "1.234");
    await user.click(screen.getByRole("button", { name: "Save alert" }));
    expect(
      await screen.findByText("Enter an amount like 100 or 99.50"),
    ).toBeInTheDocument();
    expect(save.calls).toHaveLength(0);
    await user.clear(field);
    await user.type(field, "250.5");
    await user.click(screen.getByRole("button", { name: "Save alert" }));
    await screen.findByText("Low-balance alert saved.");
    expect(save.calls[0].body).toEqual({ low_balance_threshold_poisha: 25050 });
  });

  it("[CO-SMS-061] settings saves the weekly limit and the opt-out link switch", async () => {
    get(endpoints.smsBalance, balance());
    get(endpoints.smsComplianceSettings, {
      promoCapPerWeek: 2,
      customCap: null,
      optOutFooter: false,
    });
    get(endpoints.smsOptOuts, { entries: [], nextBefore: null });
    const save = captureRequests("patch", endpoints.smsComplianceSettings, {});
    const { user } = renderWithProviders(<Settings />, { permissions: ALL });
    const cap = await screen.findByLabelText(
      "Promotional messages per customer per week",
    );
    await user.clear(cap);
    await user.type(cap, "3");
    await user.click(screen.getByRole("button", { name: "Save limit" }));
    await waitFor(() => expect(save.calls).toHaveLength(1));
    expect(save.calls[0].body).toEqual({ promo_cap_per_week: 3 });
    await user.click(
      screen.getByRole("switch", {
        name: "Add an opt-out link to promotional SMS",
      }),
    );
    await waitFor(() => expect(save.calls).toHaveLength(2));
    expect(save.calls[1].body).toEqual({ opt_out_footer: true });
  });

  it("[CO-SMS-062] settings adds, lists, loads more and removes opt-outs, and shows a server error", async () => {
    get(endpoints.smsBalance, balance());
    get(endpoints.smsComplianceSettings, {
      promoCapPerWeek: 2,
      customCap: 2,
      optOutFooter: true,
    });
    server.use(
      http.get(`${API}${endpoints.smsOptOuts}`, ({ request }) =>
        ok(
          new URL(request.url).searchParams.get("before")
            ? {
                entries: [
                  {
                    id: 1,
                    phone: "8801811111111",
                    source: "MANUAL",
                    createdAt: "2026-11-01T00:00:00Z",
                  },
                ],
                nextBefore: null,
              }
            : {
                entries: [
                  {
                    id: 2,
                    phone: "8801712345678",
                    source: "MANUAL",
                    createdAt: "2026-11-02T00:00:00Z",
                  },
                ],
                nextBefore: 2,
              },
        ),
      ),
    );
    const add = captureRequests("post", endpoints.smsOptOuts, {
      phone: "8801912345678",
      added: true,
    });
    const remove = captureRequests(
      "delete",
      endpoints.smsOptOut("8801712345678"),
      { removed: true },
    );
    const { user } = renderWithProviders(<Settings />, { permissions: ALL });
    expect(await screen.findByText("8801712345678")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Load more" }));
    expect(await screen.findByText("8801811111111")).toBeInTheDocument();
    await user.type(
      screen.getByLabelText("Phone number to opt out"),
      "01912345678",
    );
    await user.click(screen.getByRole("button", { name: "Add" }));
    await screen.findByText("Number added to the opt-out list.");
    expect(add.calls[0].body).toEqual({ phone: "01912345678" });
    await user.click(
      screen.getByRole("button", { name: "Remove 8801712345678" }),
    );
    await screen.findByText("Number removed from the opt-out list.");
    expect(remove.calls).toHaveLength(1);
    server.use(
      http.post(`${API}${endpoints.smsOptOuts}`, () =>
        fail(400, "That is not a Bangladeshi mobile number"),
      ),
    );
    await user.type(screen.getByLabelText("Phone number to opt out"), "123");
    await user.click(screen.getByRole("button", { name: "Add" }));
    expect(
      await screen.findByText("That is not a Bangladeshi mobile number"),
    ).toBeInTheDocument();
  });

  it("[CO-SMS-063] settings shows the settings error", async () => {
    get(endpoints.smsBalance, balance());
    server.use(
      http.get(`${API}${endpoints.smsComplianceSettings}`, () =>
        fail(500, "Settings are down"),
      ),
    );
    get(endpoints.smsOptOuts, { entries: [], nextBefore: null });
    renderWithProviders(<Settings />, { permissions: ALL });
    expect(await screen.findByText("Settings are down")).toBeInTheDocument();
  });
});
