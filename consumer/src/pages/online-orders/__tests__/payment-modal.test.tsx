import { screen } from "@testing-library/react";
import { http } from "msw";
import { expect, it } from "vitest";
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
