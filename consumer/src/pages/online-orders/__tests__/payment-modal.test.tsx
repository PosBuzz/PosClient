import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http } from "msw";
import { expect, it, vi } from "vitest";
import { endpoints } from "../../../api/endpoints";
import { API, ok } from "../../../test/msw/api";
import { server } from "../../../test/msw/server";
import { renderWithProviders } from "../../../test/render";
import OrderPaymentModal from "../OrderPaymentModal";

process.env.TZ = "Asia/Dhaka";

const attempt = (over: object) => ({
  id: "pa_1",
  gateway: "SSLCOMMERZ",
  mode: "SANDBOX",
  amount: 1080,
  status: "PARTIAL_REFUNDED",
  failure_reason: null,
  risk_flagged: false,
  transaction_id: "BNK1",
  created_at: "2026-01-01T00:00:00.000Z",
  refunds: [],
  ...over,
});

const show = (attempts: object[]) => {
  server.use(
    http.get(`${API}${endpoints.storeOrderPayment(7)}`, () =>
      ok({
        sale_id: 7,
        order_number: "W-1001",
        method: "ONLINE",
        method_label: "Online payment",
        customer_reference: null,
        payment_status: "paid",
        due: 0,
        can_verify_manual: false,
        access: { manage_order: true, refund: true },
        attempts,
        refund: null,
      }),
    ),
  );
  return renderWithProviders(<OrderPaymentModal saleId={7} onClose={() => {}} onChanged={() => {}} />);
};

it("[CO-PAY-040] a payment the gateway marked as risky is flagged, and a refund that was only started does not read as paid back", async () => {
  show([
    attempt({
      risk_flagged: true,
      refunds: [{ id: 1, amount: 300, status: "PENDING", message: null }],
    }),
  ]);
  expect(await screen.findByText("Risky payment: check it before you ship")).toBeInTheDocument();
  expect(screen.getByText(/Refund ৳300\.00: started, not paid back yet/)).toBeInTheDocument();
});

it("[CO-PAY-041] a safe payment carries no risk flag and a finished refund reads done", async () => {
  show([attempt({ refunds: [{ id: 2, amount: 300, status: "DONE", message: null }] })]);
  expect(await screen.findByText(/Refund ৳300\.00: done/)).toBeInTheDocument();
  expect(screen.queryByText(/Risky payment/)).not.toBeInTheDocument();
});

const unconfirmed = attempt({
  status: "EXPIRED",
  transaction_id: null,
  unconfirmed: true,
  checks: [
    {
      id: "2",
      at: "2026-01-02T00:00:00.000Z",
      source: "RECHECK",
      hint: null,
      gateway_status: "FAILED",
      result_status: "REDIRECTED",
      note: null,
      answer: { status: "FAILED" },
    },
    {
      id: "1",
      at: "2026-01-01T00:00:00.000Z",
      source: "RETURN",
      hint: "PAID",
      gateway_status: "ERROR",
      result_status: "REDIRECTED",
      note: "The gateway did not answer.",
      answer: null,
    },
  ],
});

it("[CO-PAY-042] an unconfirmed payment is announced with a Check again button, and every check is listed with its source, what was said and the answer", async () => {
  let asked = 0;
  server.use(
    http.get(`${API}${endpoints.storeOrderPayment(7)}`, () =>
      ok({
        sale_id: 7,
        order_number: "W-1001",
        method: "ONLINE",
        method_label: "Online payment",
        customer_reference: null,
        payment_status: "due",
        due: 1080,
        can_verify_manual: false,
        access: { manage_order: true, refund: false },
        unconfirmed_message: "Payment unconfirmed, check the gateway panel",
        attempts: [unconfirmed],
        refund: null,
      }),
    ),
    http.post(`${API}${endpoints.storeOrderCheck(7, "pa_1")}`, () => {
      asked += 1;
      return ok({ check: { paid: false, message: "The gateway still does not show a payment." } });
    }),
  );
  renderWithProviders(<OrderPaymentModal saleId={7} onClose={() => {}} onChanged={() => {}} />);
  expect(await screen.findByText("Payment unconfirmed, check the gateway panel")).toBeInTheDocument();
  expect(screen.getByText("History of checks (2)")).toBeInTheDocument();
  expect(screen.getByText("Automatic recheck")).toBeInTheDocument();
  expect(screen.getByText("Customer came back")).toBeInTheDocument();
  expect(screen.getByText(/The browser said paid\. Gateway: could not be asked\. Payment still open\./)).toBeInTheDocument();
  expect(screen.getByText("The gateway did not answer.")).toBeInTheDocument();
  expect(screen.getByText(/"status": "FAILED"/)).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Check again" }));
  await vi.waitFor(() => expect(asked).toBe(1));
});

it("[CO-PAY-043] a payment that is not unconfirmed offers no Check again and no warning", async () => {
  show([attempt({ status: "PAID", checks: [] })]);
  expect(await screen.findByText(/SSLCOMMERZ \(Sandbox\)/)).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Check again" })).not.toBeInTheDocument();
  expect(screen.queryByText(/Payment unconfirmed/)).not.toBeInTheDocument();
  expect(screen.queryByText(/History of checks/)).not.toBeInTheDocument();
});

const withAccess = (access: { manage_order: boolean; refund: boolean }) => {
  server.use(
    http.get(`${API}${endpoints.storeOrderPayment(7)}`, () =>
      ok({
        sale_id: 7,
        order_number: "W-1001",
        method: "ONLINE",
        method_label: "Online payment",
        customer_reference: null,
        payment_status: "due",
        due: 1080,
        can_verify_manual: false,
        access,
        unconfirmed_message: null,
        attempts: [
          unconfirmed,
          attempt({
            id: "pa_2",
            status: "PAID",
            refunds: [{ id: 5, amount: 100, status: "FAILED", message: "No answer" }],
          }),
        ],
        refund: null,
      }),
    ),
  );
  renderWithProviders(<OrderPaymentModal saleId={7} onClose={() => {}} onChanged={() => {}} />);
};

it("[CO-PERM-030] Check again shows only to someone who manages web orders, and Try again on a failed refund only to someone who may refund (D-110)", async () => {
  withAccess({ manage_order: false, refund: false });
  expect(await screen.findByText(/Refund ৳100\.00: failed/)).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Check again" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
});

it("[CO-PERM-031] with both permissions the same dialog offers Check again and Try again", async () => {
  withAccess({ manage_order: true, refund: true });
  expect(await screen.findByRole("button", { name: "Check again" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
});
