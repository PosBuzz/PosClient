import { screen } from "@testing-library/react";
import { http } from "msw";
import { expect, it, vi } from "vitest";
import { endpoints } from "../../../api/endpoints";
import { API, ok } from "../../../test/msw/api";
import { captureRequests } from "../../../test/msw/capture";
import { server } from "../../../test/msw/server";
import { renderWithProviders } from "../../../test/render";
import Page from "../index";

it("[AD-SMOKE-security] shows the force setting and bounced admins, saves the setting and fixes a shop Admin's email", async () => {
  const errors = vi.spyOn(console, "error");
  server.use(
    http.get(`${API}${endpoints.securitySettings}`, () =>
      ok({ force_admin_two_factor: true }),
    ),
    http.get(`${API}${endpoints.flaggedAdmins}`, () =>
      ok([
        {
          kind: "shop_admin",
          id: 41,
          name: "Rupa Owner",
          email: "rupa@bounced.test",
          company_name: "Rupkotha",
          reason: "BOUNCED",
        },
      ]),
    ),
    http.get(`${API}${endpoints.user}`, () =>
      ok([{ id: 2, name: "Other Admin", email: "other@example.test" }]),
    ),
  );
  const saved = captureRequests("patch", endpoints.securitySettings, {
    force_admin_two_factor: false,
  });
  const reset = captureRequests("post", endpoints.resetUserTwoFactor(41), {
    reset: true,
    email_changed: true,
  });
  const { user } = renderWithProviders(<Page />);
  const force = await screen.findByRole("switch", {
    name: "Force two-step login for all shop Admins",
  });
  expect(force).toBeChecked();
  expect(await screen.findByText("rupa@bounced.test")).toBeVisible();
  expect(screen.getByText("Rupkotha")).toBeVisible();

  await user.click(force);
  await screen.findByText("Setting saved.");
  expect(saved.calls[0].body).toEqual({ force_admin_two_factor: false });

  await user.click(screen.getByRole("button", { name: "Fix email" }));
  await user.type(screen.getByLabelText("New email"), "rupa@fixed.test");
  await user.click(screen.getByRole("button", { name: /Save and reset/ }));
  await screen.findByText(/Reset\. The person was notified/);
  expect(reset.calls[0].body).toEqual({ email: "rupa@fixed.test" });
  expect(errors).not.toHaveBeenCalled();
});
