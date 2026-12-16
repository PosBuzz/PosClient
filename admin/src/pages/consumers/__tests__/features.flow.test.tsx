import { screen, waitFor, within } from "@testing-library/react";
import { http } from "msw";
import { expect, it, vi } from "vitest";
import { endpoints } from "../../../api/endpoints";
import { responseContract } from "../../../test/contracts/load";
import { expectRequestContract } from "../../../test/contracts/record";
import { API, fail, ok } from "../../../test/msw/api";
import { captureRequests } from "../../../test/msw/capture";
import { server } from "../../../test/msw/server";
import { renderWithProviders } from "../../../test/render";
import Page from "../index";

const consumer = responseContract<any[]>("admin-consumers")[0];
const overridesPath = endpoints.consumerFeatureOverrides(consumer.id);

const withFeatures = (permissions?: string[]) => {
  server.use(
    http.get(`${API}${overridesPath}`, () =>
      ok(responseContract("admin-consumer-feature-overrides")),
    ),
  );
  return renderWithProviders(<Page />, permissions ? { permissions } : {});
};

async function openFeatures(user: ReturnType<typeof withFeatures>["user"]) {
  const row = (await screen.findByText(consumer.company_name)).closest("tr")!;
  await user.click(within(row).getByRole("button", { name: /Features/ }));
  return screen.findByTestId("feature-online_store");
}
/** The override modal, found through its title (antd gives the modal no accessible name in jsdom). */
const modal = async (title: RegExp) =>
  within(
    (await screen.findByText(title)).closest<HTMLElement>(
      ".ant-modal-content",
    )!,
  );
const card = (key: string) => within(screen.getByTestId(`feature-${key}`));

it("[AD-FLOW-FEAT-001] the Features drawer shows each feature with the plan's value, the shop's override and what the shop has now", async () => {
  const errors = vi.spyOn(console, "error");
  const { user } = withFeatures();
  await openFeatures(user);

  expect(screen.getByText("Super Admin", { exact: false })).toBeInTheDocument();
  // from the plan, with its limit
  expect(
    card("online_store.products").getByText("Included, limit 500"),
  ).toBeInTheDocument();
  expect(
    card("online_store.products").getByText(/On now, limit 500/),
  ).toBeInTheDocument();
  expect(card("online_store.products").getByText("None")).toBeInTheDocument();
  // an add-on the plan lacks: the override gives it
  expect(card("messaging.sms").getByText("Not included")).toBeInTheDocument();
  expect(
    card("messaging.sms").getByText(/On now \(from override\)/),
  ).toBeInTheDocument();
  expect(card("messaging.sms").getByText("C4 trial")).toBeInTheDocument();
  expect(card("messaging.sms").getByText(/By Super Admin/)).toBeInTheDocument();
  // nothing at all
  expect(card("campaigns").getByText("Off now")).toBeInTheDocument();
  expect(
    card("campaigns").getByRole("button", { name: "Add override" }),
  ).toBeInTheDocument();
  expect(
    card("messaging.sms").getByRole("button", { name: "Edit override" }),
  ).toBeInTheDocument();
  expect(errors).not.toHaveBeenCalled();
});

it("[AD-FLOW-FEAT-002] adds an override for a feature the plan lacks, with expiry and reason, and records the request", async () => {
  const errors = vi.spyOn(console, "error");
  const saved = captureRequests(
    "put",
    endpoints.consumerFeatureOverride(consumer.id, "campaigns"),
    { id: 9 },
  );
  const { user } = withFeatures();
  await openFeatures(user);
  await user.click(
    card("campaigns").getByRole("button", { name: "Add override" }),
  );
  const dialog = await modal(/Add override: Campaigns/);
  // a feature the shop lacks starts "on"
  expect(dialog.getByRole("switch")).toBeChecked();
  await user.type(
    dialog.getByRole("textbox", { name: "Reason" }),
    "  30-day trial  ",
  );
  await user.type(
    dialog.getByLabelText("Expires (optional)"),
    "2040-01-01 10:00{Enter}",
  );
  await user.click(dialog.getByRole("button", { name: "Save" }));
  await screen.findByText("Saved Successfully");

  expect(saved.calls).toHaveLength(1);
  expect(saved.calls[0].body).toEqual({
    enabled: true,
    limit_value: null,
    expires_at: new Date("2040-01-01T10:00").toISOString(),
    reason: "30-day trial",
  });
  expectRequestContract("admin-consumer-feature-override-save", {
    method: "PUT",
    path: endpoints.consumerFeatureOverride(consumer.id, "messaging.sms"),
    auth: "admin",
    body: { ...saved.calls[0].body, expires_at: "2040-01-01T00:00:00.000Z" },
  });
  expect(errors).not.toHaveBeenCalled();
});

it("[AD-FLOW-FEAT-003] a feature with a limit takes the override's own limit; switching an override off sends no limit", async () => {
  const products = captureRequests(
    "put",
    endpoints.consumerFeatureOverride(consumer.id, "online_store.products"),
    { id: 9 },
  );
  const sms = captureRequests(
    "put",
    endpoints.consumerFeatureOverride(consumer.id, "messaging.sms"),
    { id: 9 },
  );
  const { user } = withFeatures();
  await openFeatures(user);

  await user.click(
    card("online_store.products").getByRole("button", { name: "Add override" }),
  );
  let dialog = await modal(/Add override: Online Store products/);
  // starts from the plan's limit
  const limit = await dialog.findByLabelText("Products (blank = unlimited)");
  expect(limit).toHaveValue("500");
  await user.clear(limit);
  await user.type(limit, "750");
  await user.click(dialog.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(products.calls).toHaveLength(1));
  expect(products.calls[0].body).toMatchObject({
    enabled: true,
    limit_value: 750,
    expires_at: null,
    reason: null,
  });
  await waitFor(() =>
    expect(
      screen.queryByText(/Add override: Online Store products/),
    ).toBeNull(),
  );

  // edit the existing SMS override: prefilled, then switched off
  await user.click(
    card("messaging.sms").getByRole("button", { name: "Edit override" }),
  );
  dialog = await modal(/Edit override: SMS messaging/);
  expect(dialog.getByRole("textbox", { name: "Reason" })).toHaveValue(
    "C4 trial",
  );
  await user.click(dialog.getByRole("switch"));
  await user.click(dialog.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(sms.calls).toHaveLength(1));
  expect(sms.calls[0].body).toMatchObject({
    enabled: false,
    limit_value: null,
    reason: "C4 trial",
  });
});

it("[AD-FLOW-FEAT-004] removing an override asks first, then deletes it and refreshes the list", async () => {
  let reads = 0;
  server.use(
    http.get(`${API}${overridesPath}`, () => {
      reads++;
      return ok(responseContract("admin-consumer-feature-overrides"));
    }),
  );
  const removed = captureRequests(
    "delete",
    endpoints.consumerFeatureOverride(consumer.id, "messaging.sms"),
    { success: true },
  );
  const { user } = renderWithProviders(<Page />);
  await openFeatures(user);
  await user.click(
    card("messaging.sms").getByRole("button", { name: "Remove override" }),
  );
  expect(removed.calls).toHaveLength(0);
  await user.click(await screen.findByRole("button", { name: "Remove" }));
  await screen.findByText("Override removed");
  expect(removed.calls).toHaveLength(1);
  await waitFor(() => expect(reads).toBeGreaterThan(1));
});

it("[AD-ERR-021] a refused override shows the server's message and keeps the form open", async () => {
  const message = "The expiry date must be in the future.";
  captureRequests(
    "put",
    endpoints.consumerFeatureOverride(consumer.id, "campaigns"),
    () => fail(400, message),
  );
  const { user } = withFeatures();
  await openFeatures(user);
  await user.click(
    card("campaigns").getByRole("button", { name: "Add override" }),
  );
  const dialog = await modal(/Add override: Campaigns/);
  await user.click(dialog.getByRole("button", { name: "Save" }));
  expect(await screen.findByText(message)).toBeInTheDocument();
  expect(screen.getByText(/Add override: Campaigns/)).toBeInTheDocument();
});

it("[AD-FLOW-FEAT-005] a super-admin who can only view consumers sees the features but no add, edit or remove buttons", async () => {
  const { user } = withFeatures(["show_consumers"]);
  await openFeatures(user);
  expect(card("messaging.sms").getByText("C4 trial")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Add override" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Edit override" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Remove override" })).toBeNull();
});
