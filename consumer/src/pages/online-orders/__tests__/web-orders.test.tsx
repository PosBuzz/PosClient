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
const order = list.data[0];
const web = {
  ...order,
  id: 201,
  sale_number: "W-1001",
  customer_name: "Rina Akter",
  customer_phone: "01712345678",
  stock_mode: "HOLD_THEN_DEDUCT",
  stock_state: "HELD",
  hold_expired_at: null,
  online_order_meta: {
    source: "WEB",
    payment_method: "COD",
    ship_address: "House 5, Road 3, Dhanmondi",
    ship_area: "OUTSIDE_DHAKA",
    ship_district: "Sylhet",
    ship_note: "Call at the gate",
  },
};
const counter = {
  ...order,
  id: 202,
  sale_number: "S-202",
  online_order_meta: null,
};

function serve(rows: object[]) {
  server.use(
    http.get(`${API}${endpoints.getSales}/online-orders/list`, () =>
      ok({ ...list, data: rows }),
    ),
    http.get(`${API}${endpoints.getSales}/online-orders/stats`, () =>
      ok(responseContract("online-orders-stats")),
    ),
    http.get(`${API}/consumer/delivery-partners`, () =>
      ok(responseContract("delivery-partners-list")),
    ),
  );
}
const rowOf = async (n: string) =>
  within((await screen.findAllByText(n))[0].closest("tr")!);

it("[CO-ONL-010] a web order is marked Website and shows where it goes; a counter order shows neither", async () => {
  serve([web, counter]);
  renderWithProviders(<OnlineOrders />);
  const webRow = await rowOf("W-1001");
  expect(webRow.getByText("Website")).toBeInTheDocument();
  expect(
    webRow.getByText(/House 5, Road 3, Dhanmondi, Sylhet \(Outside Dhaka\)/),
  ).toBeInTheDocument();
  expect(webRow.getByText("Note: Call at the gate")).toBeInTheDocument();
  expect(webRow.getByText("Stock held")).toBeInTheDocument();
  const counterRow = await rowOf("S-202");
  expect(counterRow.queryByText("Website")).toBeNull();
  expect(counterRow.queryByText(/Note:/)).toBeNull();
  expect(counterRow.queryByText("Block number")).toBeNull();
});

it("[CO-ONL-011] Blocked numbers appears only when the list has a web order", async () => {
  serve([counter]);
  const first = renderWithProviders(<OnlineOrders />);
  await rowOf("S-202");
  expect(screen.queryByRole("button", { name: "Blocked numbers" })).toBeNull();
  first.unmount();
  serve([web]);
  renderWithProviders(<OnlineOrders />);
  expect(
    await screen.findByRole("button", { name: "Blocked numbers" }),
  ).toBeInTheDocument();
});

it("[CO-ONL-012] a web order's number is blocked from its row, after a confirmation", async () => {
  serve([web]);
  let sent: any = null;
  server.use(
    http.post(`${API}${endpoints.storeBlockedPhones}`, async ({ request }) => {
      sent = await request.json();
      return ok({ id: 1, phone: "01712345678", reason: null, created_at: "" });
    }),
  );
  renderWithProviders(<OnlineOrders />);
  const row = await rowOf("W-1001");
  await userEvent.click(row.getByRole("button", { name: /Block number$/ }));
  await userEvent.click(await screen.findByRole("button", { name: "Block" }));
  await waitFor(() => expect(sent).toMatchObject({ phone: "01712345678" }));
});

it("[CO-ONL-013] the blocked numbers list adds, shows the server's refusal in words, and unblocks", async () => {
  serve([web]);
  let rows: Array<{
    id: number;
    phone: string;
    reason: string | null;
    created_at: string;
  }> = [
    { id: 5, phone: "01711111111", reason: "prank", created_at: "2026-12-01" },
  ];
  let removed: string | null = null;
  server.use(
    http.get(`${API}${endpoints.storeBlockedPhones}`, () => ok(rows)),
    http.post(`${API}${endpoints.storeBlockedPhones}`, async ({ request }) => {
      const body = (await request.json()) as { phone: string };
      if (body.phone === "12345") {
        return fail(400, "Enter a Bangladesh mobile number, like 01712345678.");
      }
      rows = [
        { id: 6, phone: body.phone, reason: null, created_at: "2026-12-01" },
        ...rows,
      ];
      return ok(rows[0]);
    }),
    http.delete(`${API}${endpoints.storeBlockedPhone(5)}`, () => {
      removed = "5";
      rows = rows.filter((row) => row.id !== 5);
      return ok({ success: true });
    }),
  );
  renderWithProviders(<OnlineOrders />);
  await userEvent.click(
    await screen.findByRole("button", { name: "Blocked numbers" }),
  );
  expect(await screen.findByText("01711111111")).toBeInTheDocument();
  expect(screen.getByText("prank")).toBeInTheDocument();

  await userEvent.type(screen.getByLabelText("Mobile number"), "12345");
  await userEvent.click(
    within(screen.getByRole("dialog")).getByRole("button", {
      name: /Block number$/,
    }),
  );
  expect(
    await screen.findByText(
      "Enter a Bangladesh mobile number, like 01712345678.",
    ),
  ).toBeInTheDocument();

  const submit = () =>
    within(screen.getByRole("dialog")).getByRole("button", {
      name: /Block number$/,
    });
  await waitFor(() => expect(submit()).not.toHaveClass("ant-btn-loading"));
  await userEvent.clear(screen.getByLabelText("Mobile number"));
  await userEvent.type(screen.getByLabelText("Mobile number"), "01722222222");
  await userEvent.click(
    within(screen.getByRole("dialog")).getByRole("button", {
      name: /Block number$/,
    }),
  );
  expect(await screen.findByText("01722222222")).toBeInTheDocument();

  await userEvent.click(screen.getAllByRole("button", { name: "Unblock" })[1]);
  await userEvent.click(await screen.findByRole("button", { name: /^OK$/ }));
  await waitFor(() => expect(removed).toBe("5"));
});

it("[CO-ONL-014] an order whose claimed payment was never confirmed says so in the list; others do not", async () => {
  serve([
    { ...web, payment_status: "due", payment_unconfirmed: true },
    counter,
  ]);
  renderWithProviders(<OnlineOrders />, {
    permissions: ["sales", "online_store.payments.view"],
  });
  const webRow = await rowOf("W-1001");
  expect(
    webRow.getByText("Payment unconfirmed, check the gateway panel"),
  ).toBeInTheDocument();
  expect((await rowOf("S-202")).queryByText(/Payment unconfirmed/)).toBeNull();
});

const store = () =>
  server.use(
    http.get(`${API}${endpoints.features}`, () =>
      ok({
        features: [{ key: "online_store", label: "Online Store", limit: null }],
      }),
    ),
  );
const online = {
  ...web,
  online_order_meta: { ...web.online_order_meta, payment_method: "ONLINE" },
};

it('[CO-PERM-010] with the Online Store, Sales alone sees the counter orders and no web order actions; "View web orders" adds the web orders and the blocked numbers to read, but not Edit Order, Block number or Payment (D-110)', async () => {
  store();
  serve([online, counter]);
  const first = renderWithProviders(<OnlineOrders />, {
    permissions: ["sales", "online_store.orders.view"],
  });
  const webRow = await rowOf("W-1001");
  expect(webRow.queryByRole("button", { name: /Edit Order/ })).toBeNull();
  expect(webRow.queryByRole("button", { name: "Block number" })).toBeNull();
  expect(webRow.queryByRole("button", { name: "Payment" })).toBeNull();
  // a counter order keeps its Edit Order: it is handled with Sales as before
  expect(
    (await rowOf("S-202")).getByRole("button", { name: /Edit Order/ }),
  ).toBeInTheDocument();
  expect(
    screen.getByRole("button", { name: "Blocked numbers" }),
  ).toBeInTheDocument();
  first.unmount();
  // Sales alone does not even get the Blocked numbers button
  serve([online, counter]);
  renderWithProviders(<OnlineOrders />, { permissions: ["sales"] });
  await rowOf("W-1001");
  expect(screen.queryByRole("button", { name: "Blocked numbers" })).toBeNull();
});

it('[CO-PERM-011] "Manage web orders" gives Edit Order and Block number; "View online payments" gives Payment (D-110)', async () => {
  store();
  serve([online]);
  renderWithProviders(<OnlineOrders />, {
    permissions: [
      "sales",
      "online_store.orders",
      "online_store.orders.view",
      "online_store.payments.view",
    ],
  });
  const row = await rowOf("W-1001");
  expect(row.getByRole("button", { name: /Edit Order/ })).toBeInTheDocument();
  expect(row.getByRole("button", { name: "Block number" })).toBeInTheDocument();
  expect(row.getByRole("button", { name: "Payment" })).toBeInTheDocument();
});

it("[CO-PERM-012] a shop without the Online Store handles its old web orders with Sales alone, as before", async () => {
  serve([online]);
  renderWithProviders(<OnlineOrders />, { permissions: ["sales"] });
  const row = await rowOf("W-1001");
  expect(row.getByRole("button", { name: /Edit Order/ })).toBeInTheDocument();
});
