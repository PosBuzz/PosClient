import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import PermissionGroups, { type PermissionOption } from "./PermissionGroups";

const options: PermissionOption[] = [
  {
    value: 1,
    action: "sales",
    module: "POS",
    title: "Sales",
    description: "Run the POS.",
  },
  { value: 2, action: "customers", module: "POS", title: "Customers" },
  {
    value: 3,
    action: "online_store.view",
    module: "ONLINE_STORE",
    title: "View Online Store",
    description: "See the Online Store menu.",
    feature_key: "online_store",
  },
  {
    value: 4,
    action: "campaigns.send",
    module: "CAMPAIGNS",
    title: "Send campaigns",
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

describe("PermissionGroups", () => {
  it("[CO-PGRP-001] lists permissions in module order with labels and descriptions, and only the modules it is given", () => {
    render(<PermissionGroups options={[...options].reverse()} />);
    const groups = screen
      .getAllByTestId(/^permission-group-/)
      .map((node) => node.getAttribute("data-testid"));
    expect(groups).toEqual([
      "permission-group-POS",
      "permission-group-ONLINE_STORE",
      "permission-group-CAMPAIGNS",
    ]);
    expect(screen.queryByTestId("permission-group-MESSAGING")).toBeNull();
    const store = screen.getByTestId("permission-group-ONLINE_STORE");
    expect(within(store).getByText("Online Store")).toBeInTheDocument();
    expect(within(store).getByText("View Online Store")).toBeInTheDocument();
    expect(
      within(store).getByText("See the Online Store menu."),
    ).toBeInTheDocument();
    expect(within(store).getByText("0 of 1")).toBeInTheDocument();
  });

  it("[CO-PGRP-002] ticking a permission reports the selected ids, keeps other groups, and updates the count", async () => {
    const onChange = vi.fn();
    const user = userEvent.setup();
    render(<Harness initial={[1]} onChange={onChange} />);
    await user.click(
      screen.getByRole("checkbox", { name: "View Online Store" }),
    );
    expect(onChange).toHaveBeenLastCalledWith([1, 3]);
    expect(
      within(screen.getByTestId("permission-group-ONLINE_STORE")).getByText(
        "1 of 1",
      ),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("checkbox", { name: "Sales" }));
    expect(onChange).toHaveBeenLastCalledWith([3]);
  });

  it("[CO-PGRP-003] a group checkbox selects and clears the whole module and shows a partial state", async () => {
    const onChange = vi.fn();
    const user = userEvent.setup();
    render(<Harness initial={[1]} onChange={onChange} />);
    const all = screen.getByRole("checkbox", {
      name: "Select all Point of sale permissions",
    });
    expect((all as HTMLInputElement).indeterminate).toBe(true);
    await user.click(all);
    expect(onChange).toHaveBeenLastCalledWith([1, 2]);
    expect((all as HTMLInputElement).checked).toBe(true);
    await user.click(all);
    expect(onChange).toHaveBeenLastCalledWith([]);
  });

  it("[CO-PGRP-004] a POS guide can add longer text and chips, and with no permissions it says so", () => {
    render(
      <PermissionGroups
        options={options.slice(0, 1)}
        extra={() => ({ summary: "Longer sales text.", gives: ["Returns"] })}
      />,
    );
    expect(screen.getByText("Longer sales text.")).toBeInTheDocument();
    expect(screen.queryByText("Run the POS.")).toBeNull();
    expect(screen.getByText("Returns")).toBeInTheDocument();
    render(<PermissionGroups options={[]} />);
    expect(
      screen.getByText("Permissions will appear once they load."),
    ).toBeInTheDocument();
  });
});
