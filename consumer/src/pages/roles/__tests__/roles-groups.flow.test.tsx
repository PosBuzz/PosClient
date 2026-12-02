import { screen, waitFor, within } from "@testing-library/react";
import { http } from "msw";
import { expect, it, vi } from "vitest";
import { endpoints } from "../../../api/endpoints";
import { responseContract } from "../../../test/contracts/load";
import { API, ok } from "../../../test/msw/api";
import { captureRequests } from "../../../test/msw/capture";
import { server } from "../../../test/msw/server";
import { renderWithProviders } from "../../../test/render";
import Page from "../index";

const contract = () => responseContract<any[]>("plan-permissions");
const idOf = (action: string) =>
  contract().find((p) => p.action === action).value;

it("[CO-PGRP-010] the role editor groups permissions by module with readable labels and sends the chosen ids from several groups", async () => {
  const errors = vi.spyOn(console, "error");
  server.use(
    http.get(`${API}${endpoints.role}`, () => ok([])),
    http.get(`${API}${endpoints.planPermissions}`, () => ok(contract())),
  );
  const created = captureRequests("post", endpoints.role);
  const { user } = renderWithProviders(<Page />);
  await user.click(await screen.findByRole("button", { name: /Add New/ }));
  await user.type(await screen.findByLabelText("Name"), "Store clerk");

  const pos = await screen.findByTestId("permission-group-POS");
  const store = screen.getByTestId("permission-group-ONLINE_STORE");
  expect(within(pos).getByText("Point of sale")).toBeInTheDocument();
  expect(within(store).getByText("Online Store")).toBeInTheDocument();
  // labels and descriptions come from the server, not raw keys
  expect(within(store).getByText("View Online Store")).toBeInTheDocument();
  expect(within(store).getByText("Manage web orders")).toBeInTheDocument();
  expect(within(store).queryByText("online_store.view")).toBeNull(); // no raw keys
  // groups the shop's plan lacks are not shown at all
  expect(screen.queryByTestId("permission-group-CAMPAIGNS")).toBeNull();
  expect(screen.queryByTestId("permission-group-MESSAGING")).toBeNull();

  await user.click(within(pos).getByRole("checkbox", { name: "Sales" }));
  await user.click(
    within(store).getByRole("checkbox", { name: "View Online Store" }),
  );
  await user.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(created.calls).toHaveLength(1));
  expect(created.calls[0].body.name).toBe("Store clerk");
  expect([...created.calls[0].body.permission_ids].sort()).toEqual(
    [idOf("sales"), idOf("online_store.view")].sort(),
  );
  expect(errors).not.toHaveBeenCalled();
});

it("[CO-PGRP-011] editing a role shows its permissions ticked across groups and the table lists them by label", async () => {
  const errors = vi.spyOn(console, "error");
  const role = {
    id: 7,
    name: "Store clerk",
    permissions: ["sales", "online_store.orders"].map((action) => ({
      permission_id: idOf(action),
      permission: {
        action,
        label: contract().find((p) => p.action === action).title,
      },
    })),
  };
  server.use(
    http.get(`${API}${endpoints.role}`, () => ok([role])),
    http.get(`${API}${endpoints.planPermissions}`, () => ok(contract())),
  );
  const { user } = renderWithProviders(<Page />);
  const row = (await screen.findByText("Store clerk")).closest("tr")!;
  expect(within(row).getByText("Manage web orders")).toBeInTheDocument();
  expect(within(row).getByText("Sales")).toBeInTheDocument();
  await user.click(within(row).getByRole("button", { name: /edit/i }));
  const store = await screen.findByTestId("permission-group-ONLINE_STORE");
  expect(
    within(store).getByRole("checkbox", { name: "Manage web orders" }),
  ).toBeChecked();
  expect(
    within(store).getByRole("checkbox", { name: "View Online Store" }),
  ).not.toBeChecked();
  expect(
    within(store).getByText(
      `1 of ${contract().filter((p) => p.module === "ONLINE_STORE").length}`,
    ),
  ).toBeInTheDocument();
  expect(errors).not.toHaveBeenCalled();
});

const withRequires = () =>
  contract().map((p) => ({
    ...p,
    requires:
      p.action === "promotions.manage"
        ? {
            permissions: [
              {
                any_of: ["promotions.view"],
                labels: ["View promotions"],
                reason:
                  "Changing a promotion starts from the list of promotions, which needs permission to see promotions.",
              },
            ],
            features: [],
          }
        : { permissions: [], features: [] },
  }));

it("[CO-DEP-010] saving a role whose permission lacks a requirement is blocked with the reason, nothing is sent; Add required permissions fixes it and the save goes through", async () => {
  server.use(
    http.get(`${API}${endpoints.role}`, () => ok([])),
    http.get(`${API}${endpoints.planPermissions}`, () => ok(withRequires())),
  );
  const created = captureRequests("post", endpoints.role);
  const { user } = renderWithProviders(<Page />);
  await user.click(await screen.findByRole("button", { name: /Add New/ }));
  await user.type(await screen.findByLabelText("Name"), "Promoter");
  await user.click(
    await screen.findByRole("checkbox", { name: "Manage promotions" }),
  );
  await user.click(screen.getByRole("button", { name: "Save" }));
  expect(
    (await screen.findAllByText(/"Manage promotions" needs "View promotions"/))
      .length,
  ).toBeGreaterThan(0);
  expect(created.calls).toHaveLength(0);

  await user.click(
    screen.getByRole("button", { name: "Add required permissions" }),
  );
  await user.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(created.calls).toHaveLength(1));
  expect([...created.calls[0].body.permission_ids].sort()).toEqual(
    [idOf("promotions.manage"), idOf("promotions.view")].sort(),
  );
});

it("[CO-DEP-011] editing a role saved before the rules shows a warning that nothing was changed, and flags what it lacks", async () => {
  const role = {
    id: 9,
    name: "Old promoter",
    permissions: [
      {
        permission_id: idOf("promotions.manage"),
        permission: { action: "promotions.manage", label: "Manage promotions" },
      },
    ],
  };
  server.use(
    http.get(`${API}${endpoints.role}`, () => ok([role])),
    http.get(`${API}${endpoints.planPermissions}`, () => ok(withRequires())),
  );
  const { user } = renderWithProviders(<Page />);
  const row = (await screen.findByText("Old promoter")).closest("tr")!;
  await user.click(within(row).getByRole("button", { name: /edit/i }));
  expect(await screen.findByTestId("legacy-role-warning")).toHaveTextContent(
    "Nothing was changed",
  );
  expect(screen.getByTestId("missing-requirements")).toBeInTheDocument();
});
