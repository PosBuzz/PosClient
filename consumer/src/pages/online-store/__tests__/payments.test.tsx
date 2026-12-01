import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { http } from "msw";
import { describe, expect, it } from "vitest";
import { endpoints } from "../../../api/endpoints";
import { API, ok } from "../../../test/msw/api";
import { captureRequests } from "../../../test/msw/capture";
import { server } from "../../../test/msw/server";
import { renderWithProviders } from "../../../test/render";
import OrderPaymentModal from "../../online-orders/OrderPaymentModal";
import Payments from "../payments";

const ALL = ["online_store.view", "online_store.payments", "online_store.secrets"];
const get = (path: string, body: unknown) =>
  server.use(http.get(`${API}${path}`, () => ok(body as never)));

const card = (over = {}) => ({
  gateway: "sslcommerz",
  label: "SSLCommerz",
  mode: "SANDBOX",
  enabled: false,
  status: "NOT_SET_UP",
  display_name: null,
  instructions: null,
  fields: [
    { name: "store_id", label: "Store ID", kind: "text", hint: "teststore001" },
    { name: "store_passwd", label: "Store password", kind: "secret", hint: "••••7788" },
  ],
  credentials_saved: { SANDBOX: true, LIVE: false },
  last_test_at: null,
  last_test_ok: null,
  last_test_mode: null,
  webhook: { setup: "per-request", url: null },
  ...over,
});
const overview = (over = {}) => ({
  encryption_ready: true,
  plan: { gateways_allowed: true, limit: null, on: 0 },
  gateways: [card()],
  manual: [
    { method: "MANUAL_BKASH", enabled: false, account_number: null, instructions: null },
    { method: "MANUAL_NAGAD", enabled: false, account_number: null, instructions: null },
  ],
  support_session: null,
  activity: [],
  ...over,
});

describe("Online Store payments screen", () => {
  it("[CO-PAY-001] shows each gateway with its status, mode and only the hints of saved keys, never a secret", async () => {
    get(endpoints.storePayments, overview());
    renderWithProviders(<Payments />, { permissions: ALL });
    expect(await screen.findByText("SSLCommerz")).toBeInTheDocument();
    expect(screen.getByText("Not set up")).toBeInTheDocument();
    expect(screen.getByPlaceholderText("teststore001")).toBeInTheDocument();
    expect(screen.getByPlaceholderText("••••7788")).toBeInTheDocument();
    expect(screen.getByLabelText("Store password")).toHaveValue("");
    expect(screen.getByLabelText("Store password")).toHaveAttribute("type", "password");
    expect(screen.getByText(/Sandbox is for testing/)).toBeInTheDocument();
    expect(screen.getByRole("switch", { name: "SSLCommerz on or off" })).not.toBeChecked();
  });

  it("[CO-PAY-002] saving keys sends only the fields typed, then the form is empty again", async () => {
    get(endpoints.storePayments, overview());
    const sent = captureRequests("put", endpoints.storePaymentCredentials("sslcommerz"), overview());
    const { user } = renderWithProviders(<Payments />, { permissions: ALL });
    await screen.findByText("SSLCommerz");
    const save = screen.getByRole("button", { name: "Save keys" });
    expect(save).toBeDisabled();
    await user.type(screen.getByLabelText("Store password"), "new-secret-pass");
    await user.click(save);
    await waitFor(() => expect(sent.calls).toHaveLength(1));
    expect(sent.calls[0].body).toEqual({ mode: "SANDBOX", fields: { store_passwd: "new-secret-pass" } });
    expect(await screen.findByText(/Keys saved/)).toBeInTheDocument();
    expect(screen.getByLabelText("Store password")).toHaveValue("");
  });

  it("[CO-PAY-003] a test shows the plain result, and a refused On switch shows the server's reason", async () => {
    get(endpoints.storePayments, overview());
    captureRequests("post", endpoints.storePaymentTest("sslcommerz"), { ok: false, message: "Wrong store ID or password." });
    server.use(
      http.patch(`${API}${endpoints.storePaymentGateway("sslcommerz")}`, () =>
        new Response(JSON.stringify({ statusCode: 400, message: "Test the connection in Sandbox mode before turning it on.", error: "Bad Request" }), { status: 400, headers: { "content-type": "application/json" } }),
      ),
    );
    const { user } = renderWithProviders(<Payments />, { permissions: ALL });
    await screen.findByText("SSLCommerz");
    await user.click(screen.getByRole("button", { name: "Test connection" }));
    expect(await screen.findByText("Wrong store ID or password.")).toBeInTheDocument();
    await user.click(screen.getByRole("switch", { name: "SSLCommerz on or off" }));
    expect(await screen.findByText("Test the connection in Sandbox mode before turning it on.")).toBeInTheDocument();
  });

  it("[CO-PAY-004] without the gateway keys permission the key inputs are locked and say why; without the payments permission nothing can be switched", async () => {
    get(endpoints.storePayments, overview());
    renderWithProviders(<Payments />, { permissions: ["online_store.view", "online_store.payments"] });
    await screen.findByText("SSLCommerz");
    expect(screen.getByLabelText("Store password")).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Save keys" })).toBeNull();
    expect(screen.getByText("Saving keys needs the Gateway keys permission.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Allow PosBuzz support/ })).toBeNull();
  });

  it("[CO-PAY-005] a gateway with an IPN address shows what to give it, and a plan without gateways or a server without a key says so", async () => {
    get(
      endpoints.storePayments,
      overview({
        encryption_ready: false,
        plan: { gateways_allowed: false, limit: null, on: 0 },
        gateways: [card({ gateway: "bkash", label: "bKash", webhook: { setup: "ask-support", url: "https://api.example/api/v1/public/pay/bkash/tok/ipn" } })],
      }),
    );
    renderWithProviders(<Payments />, { permissions: ALL });
    expect(await screen.findByText(/Gateway keys cannot be saved on this server yet/)).toBeInTheDocument();
    expect(screen.getByText(/Your plan does not include online payment gateways/)).toBeInTheDocument();
    expect(screen.getByText(/https:\/\/api.example\/api\/v1\/public\/pay\/bkash\/tok\/ipn/)).toBeInTheDocument();
  });

  it("[CO-PAY-006] manual bKash needs the shop's number, and support access can be allowed and listed in the activity", async () => {
    get(endpoints.storePayments, overview({ activity: [{ action: "payment.credentials_saved", target: "sslcommerz", at: "2026-12-01T06:00:00.000Z", by: "PosBuzz support (Sadia)" }] }));
    const manual = captureRequests("patch", endpoints.storePaymentManual("bkash"), overview());
    const support = captureRequests("post", endpoints.storePaymentSupport, overview());
    const { user } = renderWithProviders(<Payments />, { permissions: ALL });
    await screen.findByText("bKash send money");
    expect(screen.getByText(/credentials saved \(sslcommerz\) by PosBuzz support \(Sadia\)/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Your bKash number"), { target: { value: "01712345678" } });
    await user.click(within(screen.getByText("bKash send money").closest(".ant-card") as HTMLElement).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(manual.calls).toHaveLength(1));
    expect(manual.calls[0].body).toEqual({ account_number: "01712345678", instructions: "" });
    await user.click(screen.getByRole("button", { name: /Allow PosBuzz support for 24 hours/ }));
    await waitFor(() => expect(support.calls[0]?.body).toEqual({ hours: 24 }));
  });
});

const summary = (over = {}) => ({
  sale_id: 5,
  order_number: "W-1001",
  method: "MANUAL_BKASH",
  method_label: "bKash (send money)",
  customer_reference: "9A8B7C6D5E",
  payment_status: "due",
  due: 1080,
  can_verify_manual: true,
  access: { manage_order: true, refund: true },
  attempts: [],
  refund: null,
  ...over,
});

describe("Online order payment dialog", () => {
  const open = (saleId = 5) => renderWithProviders(<OrderPaymentModal saleId={saleId} onClose={() => {}} onChanged={() => {}} />, { permissions: ["online_store.orders"] });

  it("[CO-PAY-007] aamarPay, ShurjoPay, PortWallet and EPS each show their own fields, and only the one that needs an address registered shows it", async () => {
    const fields = (names: Array<[string, string, string]>) =>
      names.map(([name, label, kind]) => ({ name, label, kind, hint: null }));
    get(
      endpoints.storePayments,
      overview({
        gateways: [
          card({
            gateway: "aamarpay",
            label: "aamarPay",
            fields: fields([["store_id", "Store ID", "text"], ["signature_key", "Signature key", "secret"]]),
            credentials_saved: { SANDBOX: false, LIVE: false },
            webhook: { setup: "ask-support", url: "https://api.example/api/v1/public/pay/aamarpay/tok/ipn" },
          }),
          card({
            gateway: "shurjopay",
            label: "ShurjoPay",
            fields: fields([["username", "Username", "text"], ["password", "Password", "secret"], ["prefix", "Order prefix", "text"]]),
            credentials_saved: { SANDBOX: false, LIVE: false },
            webhook: { setup: "none", url: null },
          }),
          card({
            gateway: "eps",
            label: "EPS",
            fields: fields([["merchant_id", "Merchant ID", "text"], ["store_id", "Store ID", "text"], ["username", "Username", "text"], ["password", "Password", "secret"], ["hash_key", "Hash key", "secret"]]),
            credentials_saved: { SANDBOX: false, LIVE: false },
            webhook: { setup: "none", url: null },
          }),
          card({
            gateway: "portwallet",
            label: "PortWallet",
            fields: fields([["app_key", "App key", "text"], ["secret_key", "Secret key", "secret"]]),
            credentials_saved: { SANDBOX: false, LIVE: false },
            webhook: { setup: "per-request", url: null },
          }),
        ],
      }),
    );
    renderWithProviders(<Payments />, { permissions: ALL });
    for (const label of ["aamarPay", "ShurjoPay", "PortWallet", "EPS"]) {
      expect(await screen.findByText(label)).toBeInTheDocument();
      expect(screen.getByRole("switch", { name: `${label} on or off` })).not.toBeChecked();
    }
    expect(screen.getByLabelText("Signature key")).toHaveAttribute("type", "password");
    expect(screen.getByLabelText("Order prefix")).toHaveAttribute("type", "text");
    expect(screen.getByLabelText("Secret key")).toHaveAttribute("type", "password");
    expect(screen.getByLabelText("Hash key")).toHaveAttribute("type", "password");
    expect(screen.getByText(/pay\/aamarpay\/tok\/ipn/)).toBeInTheDocument();
    expect(screen.getAllByText(/payments need no notification address/)).toHaveLength(2);
    // Test connection waits for saved keys
    for (const button of screen.getAllByRole("button", { name: "Test connection" })) {
      expect(button).toBeDisabled();
    }
  });

  it("[CO-PAY-050] PayStation shows its merchant ID and a write-only password with their help text, the address to give PayStation support, and a test before it can be turned on", async () => {
    get(
      endpoints.storePayments,
      overview({
        gateways: [
          card({
            gateway: "paystation",
            label: "PayStation",
            fields: [
              {
                name: "merchant_id",
                label: "Merchant ID",
                kind: "text",
                hint: null,
                help: "The merchant ID PayStation gave you, like 104-1234567890.",
              },
              {
                name: "password",
                label: "Password",
                kind: "secret",
                hint: null,
                help: "The API password PayStation gave you for this merchant ID, not your merchant panel login.",
              },
            ],
            credentials_saved: { SANDBOX: false, LIVE: false },
            webhook: {
              setup: "ask-support",
              url: "https://api.example/api/v1/public/pay/paystation/tok/ipn",
            },
          }),
        ],
      }),
    );
    renderWithProviders(<Payments />, { permissions: ALL });
    expect(await screen.findByText("PayStation")).toBeInTheDocument();
    expect(
      screen.getByRole("switch", { name: "PayStation on or off" }),
    ).not.toBeChecked();
    expect(screen.getByLabelText("Merchant ID")).toHaveAttribute(
      "type",
      "text",
    );
    expect(screen.getByLabelText("Password")).toHaveAttribute(
      "type",
      "password",
    );
    expect(screen.getByText(/like 104-1234567890/)).toBeInTheDocument();
    expect(
      screen.getByText(/not your merchant panel login/),
    ).toBeInTheDocument();
    expect(screen.getByText(/pay\/paystation\/tok\/ipn/)).toBeInTheDocument();
    for (const button of screen.getAllByRole("button", {
      name: "Test connection",
    })) {
      expect(button).toBeDisabled();
    }
  });

  it("[CO-PAY-010] shows the customer's transaction ID and verifies a send-money payment after a yes", async () => {
    get(endpoints.storeOrderPayment(5), summary());
    const sent = captureRequests("post", endpoints.storeOrderVerifyManual(5), summary({ payment_status: "paid", due: 0, can_verify_manual: false }));
    const { user } = open();
    expect(await screen.findByText("9A8B7C6D5E")).toBeInTheDocument();
    expect(screen.getByText("bKash (send money)")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Verify payment" }));
    await user.click(await screen.findByRole("button", { name: "Yes, verify" }));
    await waitFor(() => expect(sent.calls).toHaveLength(1));
    expect(await screen.findByText("Payment verified.")).toBeInTheDocument();
  });

  it("[CO-PAY-011] lists gateway tries and refunds, offers a retry of a failed refund, and sends the unrecorded payment back only after a yes", async () => {
    get(
      endpoints.storeOrderPayment(5),
      summary({
        method: "ONLINE",
        method_label: "Online payment",
        customer_reference: null,
        can_verify_manual: false,
        attempts: [
          {
            id: "pa_x",
            gateway: "SSLCommerz",
            mode: "SANDBOX",
            amount: 1080,
            status: "PAID",
            failure_reason: "ORDER_CLOSED",
            transaction_id: "BNK1",
            created_at: "2026-12-01T06:00:00.000Z",
            refunds: [{ id: 9, amount: 300, status: "FAILED", message: "The payment gateway did not answer." }],
          },
        ],
        refund: { attempt_id: "pa_x", gateway: "sslcommerz", label: "SSLCommerz", amount_left: 780, can_refund: true, unrecorded: true },
      }),
    );
    const retry = captureRequests("post", endpoints.storeRefundRetry(9), {});
    const refund = captureRequests("post", endpoints.storeOrderRefund(5), {});
    const { user } = open();
    expect(await screen.findByText(/SSLCommerz \(Sandbox\): ৳1080.00, paid, BNK1/)).toBeInTheDocument();
    expect(screen.getByText("Needs attention: order closed")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(retry.calls).toHaveLength(1));
    await user.click(screen.getByRole("button", { name: "Refund the unrecorded payment" }));
    expect(refund.calls).toHaveLength(0);
    await user.click(await screen.findByRole("button", { name: "Refund" }));
    await waitFor(() => expect(refund.calls).toHaveLength(1));
    expect(refund.calls[0].body).toEqual({ amount: 780 });
  });

  it("[CO-PAY-012] a paid online order points the refund to Returns instead of offering a second way", async () => {
    get(endpoints.storeOrderPayment(5), summary({ method: "ONLINE", method_label: "Online payment", can_verify_manual: false, payment_status: "paid", due: 0, refund: { attempt_id: "pa_x", gateway: "bkash", label: "bKash", amount_left: 1080, can_refund: true, unrecorded: false } }));
    open();
    expect(await screen.findByText(/process a return and choose "Refund to the online gateway"/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Refund the unrecorded payment" })).toBeNull();
  });
});
