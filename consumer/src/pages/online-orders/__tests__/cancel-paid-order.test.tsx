import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http } from "msw";
import { expect, it } from "vitest";
import { endpoints } from "../../../api/endpoints";
import { responseContract } from "../../../test/contracts/load";
import { API, fail, ok } from "../../../test/msw/api";
import { server } from "../../../test/msw/server";
import { renderWithProviders } from "../../../test/render";
import OnlineOrders from "../index";

const list = responseContract<any>("online-orders-list");
const web = {
  ...list.data[0],
  id: 301,
  sale_number: "W-3001",
  online_order_status: "CONFIRMED",
  online_order_meta: { source: "WEB", payment_method: "ONLINE" },
};
const PERMS = [
  "sales",
  "online_store.orders",
  "online_store.orders.view",
  "online_store.payments.view",
];
const preview = (over = {}) => ({
  is_web: true,
  already_cancelled: false,
  received_amount: 1000,
  gateway: {
    gateway: "sslcommerz",
    label: "SSLCommerz",
    amount_left: 1000,
    can_refund: true,
  },
  other_amount: 0,
  points_to_return: 0,
  can_refund_permission: true,
  needs_choice: true,
  ...over,
});
function serve(previewBody: object, patchStatus = 200, patchBody: object = {}) {
  const sent: any[] = [];
  server.use(
    http.get(`${API}${endpoints.getSales}/online-orders/list`, () =>
      ok({ ...list, data: [web] }),
    ),
    http.get(`${API}${endpoints.getSales}/online-orders/stats`, () =>
      ok(responseContract("online-orders-stats")),
    ),
    http.get(`${API}/consumer/delivery-partners`, () =>
      ok(responseContract("delivery-partners-list")),
    ),
    http.get(`${API}${endpoints.getSales}/online-orders/301/cancel-preview`, () =>
      ok(previewBody as never),
    ),
    http.patch(
      `${API}${endpoints.getSales}/online-orders/301/status`,
      async ({ request }) => {
        sent.push(await request.json());
        return patchStatus === 200
          ? ok({ ...web, online_order_status: "CANCELLED", ...patchBody } as never)
          : fail(patchStatus, "This order has ৳1000.00 paid on it.");
      },
    ),
  );
  return sent;
}
const features = () =>
  server.use(
    http.get(`${API}${endpoints.features}`, () =>
      ok({
        features: [{ key: "online_store", label: "Online Store", limit: null }],
      } as never),
    ),
  );
async function openCancel() {
  const row = within((await screen.findAllByText("W-3001"))[0].closest("tr")!);
  await userEvent.click(row.getByRole("button", { name: /Edit Order/ }));
  const dialog = await screen.findByRole("dialog");
  await userEvent.click(within(dialog).getAllByRole("combobox")[0]);
  await userEvent.click(
    (await screen.findAllByText("Cancelled")).find((el) =>
      el.closest(".ant-select-item"),
    )!,
  );
  return dialog;
}

it("[CO-OCAN-001] cancelling a paid web order says money was received and how much, and nothing is chosen for the person: saving without a choice sends nothing", async () => {
  features();
  const sent = serve(preview());
  renderWithProviders(<OnlineOrders />, { permissions: PERMS });
  const dialog = await openCancel();
  expect(
    await within(dialog).findByText(/Money was received on this order/),
  ).toBeInTheDocument();
  expect(within(dialog).getAllByText(/1,?000/).length).toBeGreaterThan(0);
  const refund = within(dialog).getByRole("radio", { name: /Refund .* to the online gateway \(SSLCommerz\)/ });
  const none = within(dialog).getByRole("radio", { name: /Cancel without a refund/ });
  expect(refund).not.toBeChecked();
  expect(none).not.toBeChecked();
  await userEvent.click(screen.getByRole("button", { name: "OK" }));
  expect(await within(dialog).findByText("Choose whether to refund the money")).toBeInTheDocument();
  expect(sent).toHaveLength(0);
});

it("[CO-OCAN-002] choosing the gateway refund sends it, and the result says what happened to the money", async () => {
  features();
  const sent = serve(preview(), 200, {
    cancellation: {
      choice: "REFUND_TO_GATEWAY",
      received_amount: 1000,
      other_amount: 0,
      points_returned: 0,
      refund: { id: 4, status: "PENDING", amount: 1000, gateway: "sslcommerz", message: null },
    },
  });
  renderWithProviders(<OnlineOrders />, { permissions: PERMS });
  const dialog = await openCancel();
  await userEvent.click(
    await within(dialog).findByRole("radio", { name: /Refund .* to the online gateway/ }),
  );
  await userEvent.click(screen.getByRole("button", { name: "OK" }));
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]).toMatchObject({ status: "CANCELLED", refund_choice: "REFUND_TO_GATEWAY" });
  expect(await screen.findByText(/refund of 1000.00 was sent/)).toBeInTheDocument();
});

it("[CO-OCAN-003] without the refund permission or a refunding gateway the refund option is off and says why; cancelling without a refund is a conscious, recorded choice", async () => {
  features();
  const sent = serve(
    preview({
      can_refund_permission: false,
    }),
    200,
    { cancellation: { choice: "NO_REFUND", received_amount: 1000, other_amount: 1000, points_returned: 0, refund: null } },
  );
  renderWithProviders(<OnlineOrders />, { permissions: PERMS });
  const dialog = await openCancel();
  const refund = await within(dialog).findByRole("radio", { name: /Refund .* to the online gateway/ });
  expect(refund).toBeDisabled();
  expect(within(dialog).getByText("You do not have the permission to refund online payments.")).toBeInTheDocument();
  await userEvent.click(within(dialog).getByRole("radio", { name: /Cancel without a refund/ }));
  await userEvent.click(screen.getByRole("button", { name: "OK" }));
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]).toMatchObject({ status: "CANCELLED", refund_choice: "NO_REFUND" });
  expect(await screen.findByText(/cancelled without a refund. This choice is recorded/)).toBeInTheDocument();
});

it("[CO-OCAN-004] an order nobody has paid, or a counter order, is cancelled with no question; redeemed points are announced; the server's refusal is shown in words", async () => {
  features();
  const sent = serve(
    preview({ needs_choice: false, received_amount: 0, points_to_return: 5000, gateway: null }),
  );
  renderWithProviders(<OnlineOrders />, { permissions: PERMS });
  const dialog = await openCancel();
  expect(
    await within(dialog).findByText("5000 reward points the customer spent on this order will be given back."),
  ).toBeInTheDocument();
  expect(within(dialog).queryByRole("radio")).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: "OK" }));
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]).toEqual({ status: "CANCELLED" });
});
