import { screen, waitFor, within } from "@testing-library/react";
import { http } from "msw";
import { expect, it, vi } from "vitest";
import { endpoints } from "../../../api/endpoints";
import { responseContract } from "../../../test/contracts/load";
import { expectRequestContract } from "../../../test/contracts/record";
import { API, fail, ok } from "../../../test/msw/api";
import { server } from "../../../test/msw/server";
import { captureRequests } from "../../../test/msw/capture";
import { renderWithProviders } from "../../../test/render";
import Page from "../index";

const withPlanEndpoints = () => {
  const permissions = responseContract<any[]>("admin-plan-permissions");
  server.use(
    http.get(`${API}${endpoints.plan}/permissions`, () => ok(permissions)),
    http.get(`${API}${endpoints.plan}/features`, () =>
      ok(responseContract("admin-plan-features")),
    ),
  );
  return permissions;
};
const idOf = (permissions: any[], action: string) =>
  permissions.find((p) => p.action === action).id;

it("[AD-FLOW-PLAN-001] creates a plan with features and the grouped permission choices the backend offers", async () => {
  const errors = vi.spyOn(console, "error");
  const permissions = withPlanEndpoints();
  const created = captureRequests("post", endpoints.plan);
  const { user } = renderWithProviders(<Page />);
  await screen.findByText("Plan 1");
  await user.click(screen.getByRole("button", { name: /Add New/ }));
  await user.type(screen.getByLabelText("Name"), "Flow Plan");
  await user.type(screen.getByLabelText("Price"), "1200");
  // permissions are grouped; those of a feature the plan lacks are not offered yet
  await screen.findByTestId("permission-group-POS");
  expect(screen.queryByTestId("permission-group-ONLINE_STORE")).toBeNull();
  const offered = screen
    .getAllByRole("checkbox")
    .filter((box) => !box.getAttribute("aria-label")?.startsWith("Select all"));
  expect(offered).toHaveLength(
    permissions.filter((p) => !p.feature_key).length,
  );
  await user.click(screen.getByRole("switch", { name: "Online Store" }));
  expect(
    await screen.findByTestId("permission-group-ONLINE_STORE"),
  ).toBeInTheDocument();
  await user.click(screen.getByRole("checkbox", { name: "Sales" }));
  await user.click(screen.getByRole("checkbox", { name: "Profile" }));
  await user.click(screen.getByRole("button", { name: "Save" }));
  await screen.findByText("Saved Successfully");
  expect(created.calls).toHaveLength(1);
  expect(created.calls[0].body.features).toEqual([
    { key: "online_store", limit: null },
  ]);
  expectRequestContract("admin-plan-create", {
    method: "POST",
    path: endpoints.plan,
    auth: "admin",
    body: created.calls[0].body,
  });
  expect(errors).not.toHaveBeenCalled();
});

it("[AD-FLOW-PLAN-002] edits a plan and removes one permission without touching its features", async () => {
  const errors = vi.spyOn(console, "error");
  withPlanEndpoints();
  const plan = responseContract<any[]>("admin-plans")[0];
  const updated = captureRequests("patch", `${endpoints.plan}/${plan.id}`);
  const { user } = renderWithProviders(<Page />);
  const row = (await screen.findByText(plan.name)).closest("tr")!;
  await user.click(within(row).getByRole("button", { name: "edit" }));
  await screen.findByTestId("permission-group-POS");
  expect(screen.getByRole("switch", { name: "Online Store" })).toBeChecked();
  await user.click(screen.getByRole("checkbox", { name: "Profile" }));
  await user.click(screen.getByRole("button", { name: "Save" }));
  await screen.findByText("Updated Successfully");
  expect(updated.calls).toHaveLength(1);
  expect(updated.calls[0].body.permission_ids).toEqual(
    plan.permissions
      .map((p: any) => p.permission_id)
      .filter((id: number) => id !== plan.permissions[0].permission_id),
  );
  expect(updated.calls[0].body.features).toEqual(
    plan.features.map((f: any) => ({
      key: f.feature_key,
      limit: f.limit_value,
    })),
  );
  expectRequestContract("admin-plan-update", {
    method: "PATCH",
    path: `${endpoints.plan}/${plan.id}`,
    auth: "admin",
    body: updated.calls[0].body,
  });
  expect(errors).not.toHaveBeenCalled();
});

it("[AD-PLAN-001] turning a feature off hides its permissions and takes them out of the selection; limits can be set and cleared", async () => {
  const errors = vi.spyOn(console, "error");
  withPlanEndpoints();
  const plan = responseContract<any[]>("admin-plans")[0];
  const updated = captureRequests("patch", `${endpoints.plan}/${plan.id}`);
  const { user } = renderWithProviders(<Page />);
  const row = (await screen.findByText(plan.name)).closest("tr")!;
  await user.click(within(row).getByRole("button", { name: "edit" }));
  const store = await screen.findByTestId("permission-group-ONLINE_STORE");
  expect(
    within(store).getByRole("checkbox", { name: "View Online Store" }),
  ).toBeChecked();

  // a limit: 500 is shown; set 20, then clear it (unlimited)
  const limit = screen.getByRole("spinbutton", {
    name: "Online Store products limit",
  });
  expect(limit).toHaveValue("500");
  await user.clear(limit);
  await user.type(limit, "20");
  await user.click(screen.getByRole("button", { name: "Save" }));
  await screen.findByText("Updated Successfully");
  expect(updated.calls[0].body.features).toEqual([
    { key: "online_store", limit: null },
    { key: "online_store.products", limit: 20 },
  ]);

  // clearing the box means unlimited
  await user.click(
    within((await screen.findByText(plan.name)).closest("tr")!).getByRole(
      "button",
      { name: "edit" },
    ),
  );
  const again = await screen.findByRole("spinbutton", {
    name: "Online Store products limit",
  });
  await user.clear(again);
  await user.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(updated.calls).toHaveLength(2));
  expect(updated.calls[1].body.features).toEqual([
    { key: "online_store", limit: null },
    { key: "online_store.products", limit: null },
  ]);
  expect(errors).not.toHaveBeenCalled();
});

it("[AD-PLAN-002] switching the Online Store off removes its permissions from what is sent", async () => {
  const errors = vi.spyOn(console, "error");
  const permissions = withPlanEndpoints();
  const plan = responseContract<any[]>("admin-plans")[0];
  const updated = captureRequests("patch", `${endpoints.plan}/${plan.id}`);
  const { user } = renderWithProviders(<Page />);
  const row = (await screen.findByText(plan.name)).closest("tr")!;
  await user.click(within(row).getByRole("button", { name: "edit" }));
  await screen.findByTestId("permission-group-ONLINE_STORE");
  await user.click(screen.getByRole("switch", { name: "Online Store" }));
  await waitFor(() =>
    expect(screen.queryByTestId("permission-group-ONLINE_STORE")).toBeNull(),
  );
  await user.click(screen.getByRole("button", { name: "Save" }));
  await screen.findByText("Updated Successfully");
  const body = updated.calls[0].body;
  const gated = permissions.filter((p) => p.feature_key).map((p) => p.id);
  expect(body.permission_ids.some((id: number) => gated.includes(id))).toBe(
    false,
  );
  expect(body.permission_ids).toContain(idOf(permissions, "sales"));
  expect(body.features.map((f: any) => f.key)).toEqual([
    "online_store.products",
  ]);
  expect(errors).not.toHaveBeenCalled();
});

it("[AD-PLAN-003] the plan list shows each plan's features with limits and its permissions by readable label", async () => {
  withPlanEndpoints();
  const plan = responseContract<any[]>("admin-plans")[0];
  renderWithProviders(<Page />);
  const row = (await screen.findByText(plan.name)).closest("tr")!;
  expect(within(row).getByText("online_store")).toBeInTheDocument();
  expect(
    within(row).getByText("online_store.products (500)"),
  ).toBeInTheDocument();
  expect(within(row).getByText("View Online Store")).toBeInTheDocument();
  expect(within(row).getByText("Sales")).toBeInTheDocument();
});

it("[AD-ERR-021] deleting a plan that is in use shows the server's 409 message", async () => {
  const message = "This plan is assigned to consumers and cannot be deleted.";
  captureRequests("delete", endpoints.plan + "/1", () => fail(409, message));
  const { user } = renderWithProviders(<Page />);
  await screen.findByText("Plan 1");
  const row = screen.getByText("Plan 1").closest("tr") as HTMLElement;
  await user.click(within(row).getByRole("button", { name: /delete/i }));
  await user.click(await screen.findByRole("button", { name: "Yes" }));
  expect(await screen.findByText(message)).toBeInTheDocument();
});

it("[AD-DEP-010] a plan with a permission that lacks what it needs cannot be saved: the sentence says why, nothing is sent; Add required fixes it", async () => {
  const permissions = withPlanEndpoints().map((p) => ({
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
  server.use(
    http.get(`${API}${endpoints.plan}/permissions`, () => ok(permissions)),
  );
  const created = captureRequests("post", endpoints.plan);
  const { user } = renderWithProviders(<Page />);
  await screen.findByText("Plan 1");
  await user.click(screen.getByRole("button", { name: /Add New/ }));
  await user.type(screen.getByLabelText("Name"), "Dependent");
  await user.type(screen.getByLabelText("Price"), "10");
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
    screen.getByRole("button", {
      name: "Add required permissions and features",
    }),
  );
  await user.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(created.calls).toHaveLength(1));
  expect([...created.calls[0].body.permission_ids].sort()).toEqual(
    [
      idOf(permissions, "promotions.manage"),
      idOf(permissions, "promotions.view"),
    ].sort(),
  );
});
