import { fireEvent, screen, waitFor } from "@testing-library/react";
import { http } from "msw";
import { describe, expect, it, vi } from "vitest";
import { endpoints } from "../../../api/endpoints";
import { API, fail, ok } from "../../../test/msw/api";
import { captureRequests } from "../../../test/msw/capture";
import { server } from "../../../test/msw/server";
import { renderWithProviders } from "../../../test/render";
import Invoice from "../invoice";

const PERMS = ["messaging.view", "messaging.settings"];
const settings = (over = {}) => ({
  enabled: null,
  effective_enabled: true,
  channel: "SMS",
  exclude_walk_in: false,
  disabled_branch_ids: [],
  template: null,
  default_template: "Thanks for shopping at {shop}. Invoice: {link}",
  template_max_length: 400,
  placeholders: ["{shop}", "{link}", "{number}", "{total}"],
  sender_id: null,
  send_on_return: false,
  sample_link: "https://pos.example/i/xxxxxxxxxxxxxxxxxxxxxxxx",
  branches: [{ id: 1, name: "Main" }],
  ...over,
});
const get = (path: string, body: unknown) =>
  server.use(http.get(`${API}${path}`, () => ok(body as never)));
const quote = (over = {}) => ({
  encoding: "GSM-7",
  units: 90,
  segments: 1,
  perSegment: 160,
  route: "NONMASKED_TRANSACTIONAL",
  unitPoisha: 46,
  totalPoisha: 46,
  warnings: [],
  ...over,
});
const senders = [
  {
    id: 1,
    sender: "RAHIM",
    masked: true,
    shared: false,
    active: true,
    assigned: true,
    note: null,
  },
];

const SMS_PLAN = {
  features: [{ key: "messaging.sms", label: "SMS", limit: null }],
};
const EMAIL_PLAN = {
  features: [{ key: "messaging.email", label: "Email", limit: null }],
};

function arrange(settingsBody = settings(), plan = SMS_PLAN) {
  get(endpoints.features, plan);
  get(endpoints.invoiceSettings, settingsBody);
  get(endpoints.smsSenderIds, senders);
  get(endpoints.smsBalance, {
    channel: "SMS",
    balancePoisha: 5000,
    reservedPoisha: 0,
    lowBalanceThresholdPoisha: 10000,
    low: false,
  });
  return captureRequests("post", endpoints.smsQuote, quote());
}

describe("Digital invoice settings", () => {
  it("[CO-INV-001] shows the state, a live preview with parts, and the server's cost for a transactional message", async () => {
    const errors = vi.spyOn(console, "error");
    const q = arrange();
    renderWithProviders(<Invoice />, { permissions: PERMS });
    expect(
      await screen.findByText(
        "Customers get their invoice by message right after a sale.",
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Default rule: invoices are sent while your SMS credit/),
    ).toBeInTheDocument();
    expect(
      (await screen.findByText(/Preview:/)).parentElement,
    ).toHaveTextContent(
      /Thanks for shopping at .*Invoice: https:\/\/pos\.example\/i\//,
    );
    expect(await screen.findByText(/1 part \(GSM-7/)).toBeInTheDocument();
    expect(
      await screen.findByText(/Cost per invoice: ৳0\.46/),
    ).toBeInTheDocument();
    await waitFor(() => expect(q.calls.length).toBeGreaterThan(0));
    expect(q.calls[0].body).toMatchObject({ masked: false, type: "T" });
    expect(q.calls[0].body.body).toContain("https://pos.example/i/");
    expect(errors).not.toHaveBeenCalled();
  });

  it("[CO-INV-002] a text without {link} or with an unknown placeholder cannot be saved", async () => {
    arrange();
    const save = captureRequests(
      "patch",
      endpoints.invoiceSettings,
      settings(),
    );
    const { user } = renderWithProviders(<Invoice />, { permissions: PERMS });
    const box = await screen.findByLabelText("Invoice message");
    fireEvent.change(box, { target: { value: "Thanks!" } });
    expect(
      await screen.findByText("The message must contain {link}", {
        exact: false,
      }),
    ).toBeInTheDocument();
    const button = screen.getByRole("button", { name: "Save" });
    expect(button).toBeDisabled();
    fireEvent.change(box, { target: { value: "Hi {name} {link}" } });
    expect(
      await screen.findByText("Unknown placeholder {name}", { exact: false }),
    ).toBeInTheDocument();
    fireEvent.change(box, { target: { value: "" } });
    expect(
      await screen.findByText("cannot be empty", { exact: false }),
    ).toBeInTheDocument();
    fireEvent.change(box, { target: { value: "x".repeat(401) + "{link}" } });
    expect(
      await screen.findByText("at most 400", { exact: false }),
    ).toBeInTheDocument();
    await user.click(button);
    expect(save.calls).toHaveLength(0);
  });

  it("[CO-INV-003] placeholder buttons add to the text, and the standard message comes back with one click", async () => {
    arrange();
    const { user } = renderWithProviders(<Invoice />, { permissions: PERMS });
    const box = (await screen.findByLabelText(
      "Invoice message",
    )) as HTMLTextAreaElement;
    await user.click(screen.getByRole("button", { name: "{number}" }));
    expect(box.value).toContain("{number}");
    await user.click(
      screen.getByRole("button", { name: "Use the standard message" }),
    );
    expect(box.value).toBe("Thanks for shopping at {shop}. Invoice: {link}");
  });

  it("[CO-INV-004] saving sends every choice; the standard text is sent as null so later improvements reach the shop", async () => {
    arrange(
      settings({
        branches: [
          { id: 1, name: "Main" },
          { id: 2, name: "Uttara" },
        ],
      }),
    );
    const save = captureRequests(
      "patch",
      endpoints.invoiceSettings,
      settings(),
    );
    const { user } = renderWithProviders(<Invoice />, { permissions: PERMS });
    await screen.findByLabelText("Invoice message");
    await user.click(screen.getByRole("radio", { name: /Always send/ }));
    await user.click(screen.getByRole("radio", { name: "SMS and email" }));
    await user.click(
      screen.getByRole("switch", { name: "Skip sales without a customer" }),
    );
    await user.click(
      screen.getByRole("switch", {
        name: "Send an updated invoice after a return or exchange",
      }),
    );
    await user.click(screen.getByRole("checkbox", { name: "Uttara" }));
    await user.click(screen.getByRole("button", { name: "Save" }));
    await screen.findByText("Digital invoice settings saved.");
    expect(save.calls).toHaveLength(1);
    expect(save.calls[0].body).toEqual({
      enabled: true,
      channel: "BOTH",
      exclude_walk_in: true,
      disabled_branch_ids: [2],
      template: null,
      sender_id: null,
      send_on_return: true,
    });
  });

  it("[CO-INV-005] a shop text is sent as typed, with the chosen sender ID", async () => {
    arrange();
    const save = captureRequests(
      "patch",
      endpoints.invoiceSettings,
      settings(),
    );
    const { user } = renderWithProviders(<Invoice />, { permissions: PERMS });
    fireEvent.change(await screen.findByLabelText("Invoice message"), {
      target: { value: "Bill {number} {total}: {link}" },
    });
    await user.click(
      screen.getByRole("combobox", { name: "Send invoice SMS from" }),
    );
    await user.click(await screen.findByText("RAHIM (brand name)"));
    await user.click(screen.getByRole("button", { name: "Save" }));
    await screen.findByText("Digital invoice settings saved.");
    expect(save.calls[0].body).toMatchObject({
      template: "Bill {number} {total}: {link}",
      sender_id: "RAHIM",
    });
  });

  it("[CO-INV-006] email only hides the SMS text, and a broken saved SMS text does not block saving", async () => {
    arrange(settings({ channel: "EMAIL", template: "Thanks!" }));
    const save = captureRequests(
      "patch",
      endpoints.invoiceSettings,
      settings(),
    );
    const { user } = renderWithProviders(<Invoice />, { permissions: PERMS });
    await screen.findByRole("radio", { name: "Email" });
    expect(screen.queryByLabelText("Invoice message")).toBeNull();
    expect(screen.queryByLabelText("Send invoice SMS from")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Save" }));
    await screen.findByText("Digital invoice settings saved.");
    expect(save.calls[0].body).not.toHaveProperty("template");
    expect(save.calls[0].body.channel).toBe("EMAIL");
  });

  it("[CO-INV-007] switched off says so; a server refusal is shown in words", async () => {
    arrange(settings({ enabled: false, effective_enabled: false }));
    captureRequests("patch", endpoints.invoiceSettings, () =>
      fail(400, "That sender ID is not assigned to your shop."),
    );
    const { user } = renderWithProviders(<Invoice />, { permissions: PERMS });
    expect(
      await screen.findByText("Invoices are not being sent right now."),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(
      await screen.findByText("That sender ID is not assigned to your shop."),
    ).toBeInTheDocument();
  });

  it("[CO-INV-008] a Bangla text is counted in UCS-2 with the shorter part size", async () => {
    arrange();
    renderWithProviders(<Invoice />, { permissions: PERMS });
    fireEvent.change(await screen.findByLabelText("Invoice message"), {
      target: { value: "ধন্যবাদ {link}" },
    });
    expect(await screen.findByText(/UCS-2/)).toBeInTheDocument();
    expect(
      screen.getByText(/An English message is cheaper/),
    ).toBeInTheDocument();
  });

  it("[CO-INV-009] a load failure shows the server's message", async () => {
    server.use(
      http.get(`${API}${endpoints.invoiceSettings}`, () =>
        fail(500, "Could not read the settings"),
      ),
    );
    get(endpoints.smsSenderIds, senders);
    renderWithProviders(<Invoice />, { permissions: PERMS });
    expect(
      await screen.findByText("Could not read the settings"),
    ).toBeInTheDocument();
  });

  it("[CO-INV-010] on an email-only plan the page opens and saves, and asks for no SMS sender IDs, price or credit", async () => {
    arrange(settings({ channel: "EMAIL" }), EMAIL_PLAN);
    const asked: string[] = [];
    server.events.on("request:start", ({ request }) => {
      asked.push(new URL(request.url).pathname);
    });
    const save = captureRequests(
      "patch",
      endpoints.invoiceSettings,
      settings(),
    );
    const { user } = renderWithProviders(<Invoice />, { permissions: PERMS });
    await screen.findByRole("radio", { name: "Email" });
    await user.click(screen.getByRole("button", { name: "Save" }));
    await screen.findByText("Digital invoice settings saved.");
    expect(save.calls[0].body.channel).toBe("EMAIL");
    server.events.removeAllListeners();
    expect(asked.filter((path) => /\/messaging\/sms\//.test(path))).toEqual([]);
    expect(
      screen.queryByRole("link", { name: "Messaging settings" }),
    ).toBeNull();
  });
});
