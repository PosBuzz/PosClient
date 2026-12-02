import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import PermissionGroups, { type PermissionRow } from "./PermissionGroups";

const req = (any_of: string[], labels: string[], reason: string) => ({
  any_of,
  labels,
  reason,
});
const none = { permissions: [], features: [] };
const row = (over: Partial<PermissionRow>): PermissionRow => ({
  id: 0,
  action: "",
  module: "CAMPAIGNS",
  label: "",
  description: null,
  feature_key: null,
  requires: none,
  ...over,
});

const all: PermissionRow[] = [
  row({ id: 1, action: "campaigns.view", label: "View campaigns" }),
  row({
    id: 2,
    action: "campaigns.send_email",
    label: "Send email campaigns",
    requires: {
      permissions: [
        req(
          ["campaigns.view"],
          ["View campaigns"],
          "Sending works on the Campaigns pages.",
        ),
      ],
      features: [
        req(
          ["messaging.email"],
          ["Email messaging"],
          "An email campaign needs the email feature.",
        ),
      ],
    },
  }),
];

function Harness({
  initial = [] as number[],
  features = [] as string[],
  onAddFeatures = vi.fn(),
}) {
  const [value, setValue] = useState(initial);
  return (
    <PermissionGroups
      options={all}
      allOptions={all}
      heldFeatures={features}
      value={value}
      onChange={setValue}
      onAddFeatures={onAddFeatures}
    />
  );
}

describe("permission requirements in the plan maker (D-130)", () => {
  it("[AD-DEP-001] a permission whose permission and plan feature are missing is flagged with both sentences and text markers", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(
      screen.getByRole("checkbox", { name: "Send email campaigns" }),
    );
    const alert = screen.getByTestId("missing-requirements");
    expect(alert).toHaveAttribute("role", "alert");
    expect(
      within(alert).getByText(
        '"Send email campaigns" needs "View campaigns": Sending works on the Campaigns pages.',
      ),
    ).toBeInTheDocument();
    expect(
      within(alert).getByText(
        '"Send email campaigns" needs the plan feature "Email messaging": An email campaign needs the email feature.',
      ),
    ).toBeInTheDocument();
    const needs = screen.getByRole("list", {
      name: "What Send email campaigns needs",
    });
    expect(within(needs).getByText(/Missing/)).toBeInTheDocument();
    expect(within(needs).getByText(/Not in the plan/)).toBeInTheDocument();
  });

  it("[AD-DEP-002] Add required adds the permissions and asks the plan to turn the feature on", async () => {
    const onAddFeatures = vi.fn();
    const user = userEvent.setup();
    render(<Harness initial={[2]} onAddFeatures={onAddFeatures} />);
    await user.click(
      screen.getByRole("button", {
        name: "Add required permissions and features",
      }),
    );
    expect(onAddFeatures).toHaveBeenCalledWith(["messaging.email"]);
    expect(
      screen.getByRole("checkbox", { name: "View campaigns" }),
    ).toBeChecked();
  });

  it("[AD-DEP-003] with the feature in the plan only the permission is missing; unticking the view names the permission that depends on it and why", async () => {
    const user = userEvent.setup();
    render(<Harness initial={[1, 2]} features={["messaging.email"]} />);
    expect(screen.queryByTestId("missing-requirements")).toBeNull();
    await user.click(screen.getByRole("checkbox", { name: "View campaigns" }));
    const note = screen.getByTestId("untick-affects");
    expect(
      within(note).getByText(/"Send email campaigns" needs "View campaigns"/),
    ).toBeInTheDocument();
    await user.click(
      within(note).getByRole("button", { name: "Also untick them" }),
    );
    expect(
      screen.getByRole("checkbox", { name: "Send email campaigns" }),
    ).not.toBeChecked();
  });
});
