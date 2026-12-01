import { screen, waitFor, within } from "@testing-library/react";
import { http } from "msw";
import { describe, expect, it } from "vitest";
import { endpoints } from "../../../api/endpoints";
import { API, fail, ok } from "../../../test/msw/api";
import { captureRequests } from "../../../test/msw/capture";
import { server } from "../../../test/msw/server";
import { renderWithProviders } from "../../../test/render";
import Domains, { type AdminDomain } from "..";

const domain = (over: Partial<AdminDomain> = {}): AdminDomain => ({
  id: 4,
  hostname: "www.rupkotha.com",
  status: "NEEDS_ATTENTION",
  status_text: "Needs attention",
  is_primary: false,
  failure_reason: "Cloudflare refused this address.",
  last_checked_at: null,
  suspended: false,
  suspended_note: null,
  shop: { id: 7, name: "Rupkotha", subdomain: "rupkotha" },
  ...over,
});
const answer = (items: AdminDomain[]) => ({
  total: items.length,
  page: 1,
  limit: 20,
  counts: { NEEDS_ATTENTION: items.length },
  items,
});
const list = (items: AdminDomain[]) => {
  const urls: URL[] = [];
  server.use(
    http.get(`${API}${endpoints.storeDomains}`, ({ request }) => {
      urls.push(new URL(request.url));
      return ok(answer(items) as never);
    }),
  );
  return urls;
};
const MODIFY = ["show_consumers", "modify_consumers"];

describe("super-admin shop domains", () => {
  it("[AD-DOM-001] lists each shop's address with its state and why, and searches", async () => {
    const urls = list([domain()]);
    const { user } = renderWithProviders(<Domains />, { permissions: MODIFY });
    expect(await screen.findByText("www.rupkotha.com")).toBeInTheDocument();
    expect(screen.getByText("Rupkotha (#7)")).toBeInTheDocument();
    expect(screen.getByText("Needs attention")).toBeInTheDocument();
    expect(
      screen.getByText("Cloudflare refused this address."),
    ).toBeInTheDocument();
    await user.type(screen.getByLabelText("Search domains"), "rup{Enter}");
    await waitFor(() =>
      expect(urls[urls.length - 1].searchParams.get("search")).toBe("rup"),
    );
  });

  it("[AD-DOM-002] switches an address off with a note, and on again", async () => {
    list([
      domain(),
      domain({
        id: 5,
        hostname: "www.other.com",
        suspended: true,
        suspended_note: "Reported",
      }),
    ]);
    const off = captureRequests("post", endpoints.storeDomainSuspend(4), {
      success: true,
    });
    const on = captureRequests("post", endpoints.storeDomainResume(5), {
      success: true,
    });
    const { user } = renderWithProviders(<Domains />, { permissions: MODIFY });
    await user.click(
      await screen.findByRole("button", {
        name: "Switch off www.rupkotha.com",
      }),
    );
    const dialog = await screen.findByRole("dialog");
    await user.type(
      within(dialog).getByLabelText("Note for PosBuzz staff"),
      "  Phishing report ",
    );
    expect(off.calls).toHaveLength(0);
    await user.click(
      within(dialog).getByRole("button", { name: "Switch off" }),
    );
    await waitFor(() => expect(off.calls).toHaveLength(1));
    expect(off.calls[0].body).toEqual({ note: "Phishing report" });
    await user.click(
      screen.getByRole("button", { name: "Switch on www.other.com" }),
    );
    await waitFor(() => expect(on.calls).toHaveLength(1));
  });

  it("[AD-DOM-003] offers no switch without the modify permission and shows a load failure in words", async () => {
    list([domain()]);
    const { unmount } = renderWithProviders(<Domains />, {
      permissions: ["show_consumers"],
    });
    await screen.findByText("www.rupkotha.com");
    expect(
      screen.queryByRole("button", { name: /Switch/ }),
    ).not.toBeInTheDocument();
    unmount();
    server.use(
      http.get(`${API}${endpoints.storeDomains}`, () =>
        fail(500, "The list is unavailable."),
      ),
    );
    renderWithProviders(<Domains />, { permissions: MODIFY });
    expect(
      await screen.findByText("The list is unavailable."),
    ).toBeInTheDocument();
  });
});
