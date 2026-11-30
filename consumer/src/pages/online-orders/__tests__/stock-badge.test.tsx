import { screen, within } from "@testing-library/react";
import { http } from "msw";
import { expect, it } from "vitest";
import { endpoints } from "../../../api/endpoints";
import { responseContract } from "../../../test/contracts/load";
import { API, ok } from "../../../test/msw/api";
import { server } from "../../../test/msw/server";
import { renderWithProviders } from "../../../test/render";
import OnlineOrders from "../index";

const list = responseContract<any>("online-orders-list");
const order = list.data[0];
const row = (id: number, sale_number: string, extra: object) => ({
  ...order,
  id,
  sale_number,
  ...extra,
});

it("[CO-ONL-001] a held order says Stock held, an expired one Hold expired, and other orders have no stock badge", async () => {
  server.use(
    http.get(`${API}${endpoints.getSales}/online-orders/list`, () =>
      ok({
        ...list,
        data: [
          row(101, "W-101", {
            stock_mode: "HOLD_THEN_DEDUCT",
            stock_state: "HELD",
            hold_expired_at: null,
          }),
          row(102, "W-102", {
            stock_mode: "HOLD_THEN_DEDUCT",
            stock_state: "NONE",
            hold_expired_at: "2026-11-30T00:00:00.000Z",
          }),
          row(103, "W-103", {
            stock_mode: "HOLD_THEN_DEDUCT",
            stock_state: "OUT",
            hold_expired_at: null,
          }),
          row(104, "S-104", {
            stock_mode: "LEGACY_DEDUCTED",
            stock_state: null,
            hold_expired_at: null,
          }),
        ],
      }),
    ),
    http.get(`${API}${endpoints.getSales}/online-orders/stats`, () =>
      ok(responseContract("online-orders-stats")),
    ),
    http.get(`${API}/consumer/delivery-partners`, () =>
      ok(responseContract("delivery-partners-list")),
    ),
  );
  renderWithProviders(<OnlineOrders />);
  const cells = async (n: string) =>
    within((await screen.findAllByText(n))[0].closest("tr")!);

  const held = await cells("W-101");
  expect(held.getByText("Stock held")).toBeInTheDocument();
  expect(held.queryByText("Hold expired")).toBeNull();
  const expired = await cells("W-102");
  expect(expired.getByText("Hold expired")).toBeInTheDocument();
  expect(expired.queryByText("Stock held")).toBeNull();
  for (const n of ["W-103", "S-104"]) {
    expect((await cells(n)).queryByText(/Stock held|Hold expired/)).toBeNull();
  }
});
