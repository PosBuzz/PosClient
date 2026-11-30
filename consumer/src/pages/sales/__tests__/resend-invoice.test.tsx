import { screen, within } from "@testing-library/react";
import { http } from "msw";
import { beforeEach, expect, it } from "vitest";
import { endpoints } from "../../../api/endpoints";
import { responseContract } from "../../../test/contracts/load";
import { API, fail, ok } from "../../../test/msw/api";
import { captureRequests } from "../../../test/msw/capture";
import { server } from "../../../test/msw/server";
import { renderWithProviders } from "../../../test/render";
import Sales from "../index";

const sales = responseContract<any>("sales-list");
const withSms = () =>
  server.use(
    http.get(`${API}${endpoints.features}`, () =>
      ok({ features: [{ key: "messaging.sms", limit: null }] }),
    ),
  );
beforeEach(() =>
  server.use(http.get(`${API}${endpoints.getSales}`, () => ok(sales))),
);

it("[CO-INV-040] Resend invoice posts the sale with a fresh key and says what happened", async () => {
  withSms();
  const sale = sales.data[0];
  const resend = captureRequests("post", endpoints.invoiceResend(sale.id), {
    skipped: null,
    sms: "queued",
    email: null,
    link: "https://pos.example/i/x",
  });
  const { user } = renderWithProviders(<Sales />, {
    permissions: ["messaging.send", "sales.view"],
  });
  const row = (await screen.findByText(sale.sale_number)).closest("tr")!;
  await user.click(
    await within(row).findByRole("button", {
      name: `Resend invoice ${sale.sale_number}`,
    }),
  );
  expect(await screen.findByText("SMS on its way.")).toBeInTheDocument();
  expect(resend.calls).toHaveLength(1);
  expect(resend.calls[0].body.idempotency_key).toMatch(/^[0-9a-f-]{36}$/);
});

it("[CO-INV-041] a refusal from the server is shown, and a skipped invoice says why", async () => {
  withSms();
  const sale = sales.data[0];
  captureRequests("post", endpoints.invoiceResend(sale.id), (n) =>
    n === 1
      ? fail(403, "Your plan doesn't include SMS messaging.")
      : (ok({
          skipped: "nothing_to_send_to",
          sms: null,
          email: null,
          link: null,
        }) as Response),
  );
  const { user } = renderWithProviders(<Sales />, {
    permissions: ["messaging.send"],
  });
  const row = (await screen.findByText(sale.sale_number)).closest("tr")!;
  const button = await within(row).findByRole("button", {
    name: `Resend invoice ${sale.sale_number}`,
  });
  await user.click(button);
  expect(
    await screen.findByText("Your plan doesn't include SMS messaging."),
  ).toBeInTheDocument();
  await user.click(button);
  expect(
    await screen.findByText(/no phone number or email/),
  ).toBeInTheDocument();
});

it("[CO-INV-042] without the permission or the plan feature there is no Resend button", async () => {
  const sale = sales.data[0];
  renderWithProviders(<Sales />, { permissions: ["messaging.send"] });
  await screen.findByText(sale.sale_number);
  expect(screen.queryByRole("button", { name: /Resend invoice/ })).toBeNull();
});

it("[CO-INV-043] a shop on the plan but without messaging.send does not see it either", async () => {
  withSms();
  const sale = sales.data[0];
  renderWithProviders(<Sales />, { permissions: ["messaging.view"] });
  await screen.findByText(sale.sale_number);
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(screen.queryByRole("button", { name: /Resend invoice/ })).toBeNull();
});
