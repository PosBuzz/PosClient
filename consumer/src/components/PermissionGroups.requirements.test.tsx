import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import PermissionGroups, { type PermissionOption } from "./PermissionGroups";
import {
  affectedByRemoval,
  dependentsToRemove,
  findMissing,
  requirementError,
  withRequired,
} from "../utils/permission-requirements";

const req = (any_of: string[], labels: string[], reason: string) => ({
  any_of,
  labels,
  reason,
});
const none = { permissions: [], features: [] };

const options: PermissionOption[] = [
  {
    value: 1,
    action: "online_store.payments.view",
    module: "ONLINE_STORE",
    title: "View online payments",
    requires: none,
  },
  {
    value: 2,
    action: "online_store.payments.refund",
    module: "ONLINE_STORE",
    title: "Refund online payments",
    requires: {
      permissions: [
        req(
          ["online_store.payments.view"],
          ["View online payments"],
          "Seeing refund buttons needs permission to see payments.",
        ),
      ],
      features: [],
    },
  },
  {
    value: 3,
    action: "campaigns.view",
    module: "CAMPAIGNS",
    title: "View campaigns",
    requires: none,
  },
  {
    value: 4,
    action: "campaigns.send_email",
    module: "CAMPAIGNS",
    title: "Send email campaigns",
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
  },
];

function Harness({ initial = [] as number[], onChange = vi.fn() }) {
  const [value, setValue] = useState(initial);
  return (
    <PermissionGroups
      options={options}
      value={value}
      onChange={(ids) => {
        onChange(ids);
        setValue(ids);
      }}
    />
  );
}

describe("permission requirements in the role maker (D-130)", () => {
  it("[CO-DEP-001] ticking a permission shows what it needs and why, and flags the missing one with text and an icon, not colour only", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(
      screen.getByRole("checkbox", { name: "Refund online payments" }),
    );
    const alert = screen.getByTestId("missing-requirements");
    expect(alert).toHaveAttribute("role", "alert");
    expect(
      within(alert).getByText(
        /"Refund online payments" needs "View online payments": Seeing refund buttons needs permission to see payments\./,
      ),
    ).toBeInTheDocument();
    const needs = screen.getByRole("list", {
      name: "What Refund online payments needs",
    });
    expect(within(needs).getByText(/Missing/)).toBeInTheDocument();
  });

  it("[CO-DEP-002] Add required permissions ticks what is needed (and what that needs) in one click and clears the error", async () => {
    const onChange = vi.fn();
    const user = userEvent.setup();
    render(<Harness initial={[4]} onChange={onChange} />);
    await user.click(
      screen.getByRole("button", { name: "Add required permissions" }),
    );
    expect(onChange).toHaveBeenLastCalledWith([4, 3]);
    // the plan feature cannot be added by a role: it stays reported
    expect(
      screen.getByText(/the plan feature "Email messaging"/),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Your plan does not include it\./),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Add required permissions" }),
    ).toBeNull();
  });

  it("[CO-DEP-003] unticking a permission others depend on says which are affected and why; Keep it ticked restores it, Also untick them removes the dependants", async () => {
    const user = userEvent.setup();
    render(<Harness initial={[1, 2]} />);
    expect(screen.queryByTestId("missing-requirements")).toBeNull();
    await user.click(
      screen.getByRole("checkbox", { name: "View online payments" }),
    );
    const note = screen.getByTestId("untick-affects");
    expect(
      within(note).getByText(/affects 1 other permission/),
    ).toBeInTheDocument();
    expect(
      within(note).getByText(
        /"Refund online payments" needs "View online payments"/,
      ),
    ).toBeInTheDocument();
    await user.click(
      within(note).getByRole("button", { name: "Keep it ticked" }),
    );
    expect(
      screen.getByRole("checkbox", { name: "View online payments" }),
    ).toBeChecked();
    await user.click(
      screen.getByRole("checkbox", { name: "View online payments" }),
    );
    await user.click(
      within(screen.getByTestId("untick-affects")).getByRole("button", {
        name: "Also untick them",
      }),
    );
    expect(
      screen.getByRole("checkbox", { name: "Refund online payments" }),
    ).not.toBeChecked();
    expect(screen.queryByTestId("missing-requirements")).toBeNull();
  });

  it("[CO-DEP-004] pure helpers: findMissing, withRequired, affectedByRemoval, dependentsToRemove and the one-sentence error", () => {
    const o = options.map((x) => ({
      id: x.value,
      action: x.action,
      title: x.title!,
      requires: x.requires,
    }));
    expect(findMissing(o, [2]).map((m) => m.message)).toEqual([
      '"Refund online payments" needs "View online payments": Seeing refund buttons needs permission to see payments.',
    ]);
    expect(findMissing(o, [1, 2])).toEqual([]);
    expect(withRequired(o, [2])).toEqual([2, 1]);
    expect(affectedByRemoval(o, [2], 1).map((a) => a.optionId)).toEqual([2]);
    // a permission that was already unmet before is not blamed on the untick
    expect(affectedByRemoval(o, [2], 3)).toEqual([]);
    expect(dependentsToRemove(o, [1, 2], 1)).toEqual([2]);
    expect(requirementError(findMissing(o, [2]))).toMatch(
      /Tick the required permissions too\.$/,
    );
    expect(requirementError([])).toBeNull();
  });

  it("[CO-DEP-005] an Admin role (skipRequirements) shows no requirement notes", () => {
    render(<PermissionGroups options={options} value={[2]} skipRequirements />);
    expect(screen.queryByTestId("missing-requirements")).toBeNull();
  });
});
