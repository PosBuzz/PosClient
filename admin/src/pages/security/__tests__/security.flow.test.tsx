import { screen, within } from "@testing-library/react";
import { http } from "msw";
import { expect, it } from "vitest";
import { endpoints } from "../../../api/endpoints";
import { API, ok } from "../../../test/msw/api";
import { captureRequests } from "../../../test/msw/capture";
import { server } from "../../../test/msw/server";
import { renderWithProviders } from "../../../test/render";
import Page from "../index";

function seed() {
  server.use(
    http.get(`${API}${endpoints.securitySettings}`, () =>
      ok({ force_admin_two_factor: true }),
    ),
    http.get(`${API}${endpoints.flaggedAdmins}`, () => ok([])),
    http.get(`${API}${endpoints.user}`, () =>
      ok([{ id: 2, name: "Other Admin", email: "other@example.test" }]),
    ),
  );
}

it("[AD-2FA-020] a super-admin sees a person's security activity and resets another super-admin", async () => {
  seed();
  server.use(
    http.get(`${API}${endpoints.securityAudit("super-admin", 2)}`, () =>
      ok([
        {
          id: "9",
          action: "LOGIN_CODE_FAILED",
          actor_type: "SUPER_ADMIN",
          actor_id: 2,
          ip: "10.0.0.1",
          created_at: "2026-11-30T05:00:00.000Z",
        },
      ]),
    ),
  );
  const reset = captureRequests("post", endpoints.resetSuperAdminTwoFactor(2), {
    reset: true,
  });
  const { user } = renderWithProviders(<Page />);
  await screen.findByText("other@example.test");
  await user.click(screen.getByRole("button", { name: "Activity" }));
  const dialog = await screen.findByRole("dialog");
  expect(
    await within(dialog).findByText("LOGIN_CODE_FAILED"),
  ).toBeInTheDocument();
  expect(within(dialog).getByText("10.0.0.1")).toBeInTheDocument();
  await user.click(within(dialog).getByRole("button", { name: /Close/ }));

  await user.click(
    screen.getAllByRole("button", { name: "Reset two-step login" })[0],
  );
  await user.click(await screen.findByRole("button", { name: "OK" }));
  await screen.findByText(/They must confirm their email/);
  expect(reset.calls).toHaveLength(1);
});

it("[AD-2FA-021] a shop user is found by id: empty activity is explained and the reset also switches their code step off", async () => {
  seed();
  server.use(
    http.get(`${API}${endpoints.securityAudit("user", 77)}`, () => ok([])),
  );
  const reset = captureRequests("post", endpoints.resetUserTwoFactor(77), {
    reset: true,
    email_changed: false,
  });
  const { user } = renderWithProviders(<Page />);
  const idBox = await screen.findByLabelText("Shop user ID");
  expect(screen.getByRole("button", { name: "Show activity" })).toBeDisabled();
  await user.type(idBox, "77");
  await user.click(screen.getByRole("button", { name: "Show activity" }));
  expect(
    await screen.findByText("No security events yet."),
  ).toBeInTheDocument();
  await user.keyboard("{Escape}");

  await user.click(
    screen.getAllByRole("button", { name: "Reset two-step login" })[1],
  );
  await user.click(await screen.findByRole("button", { name: "OK" }));
  await screen.findByText(/Reset\. The person was notified/);
  expect(reset.calls[0].body).toEqual({ disable: true });
});

it("[AD-2FA-022] a failed reset shows the server message", async () => {
  seed();
  server.use(
    http.post(`${API}${endpoints.resetUserTwoFactor(5)}`, () =>
      Response.json(
        { statusCode: 404, message: "User not found" },
        { status: 404 },
      ),
    ),
  );
  const { user } = renderWithProviders(<Page />);
  await user.type(await screen.findByLabelText("Shop user ID"), "5");
  await user.click(
    screen.getAllByRole("button", { name: "Reset two-step login" })[1],
  );
  await user.click(await screen.findByRole("button", { name: "OK" }));
  expect(await screen.findByText("User not found")).toBeVisible();
});
