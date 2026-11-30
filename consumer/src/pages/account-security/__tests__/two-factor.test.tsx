import { screen, within } from "@testing-library/react";
import { http } from "msw";
import { expect, it } from "vitest";
import { endpoints } from "../../../api/endpoints";
import { API, ok } from "../../../test/msw/api";
import { captureRequests } from "../../../test/msw/capture";
import { server } from "../../../test/msw/server";
import { renderWithProviders } from "../../../test/render";
import Page from "../index";

const status = (over: object) =>
  http.get(`${API}${endpoints.twoFactorStatus}`, () =>
    ok({
      enabled: true,
      forced: false,
      emailConfirmed: true,
      emailConfigured: true,
      enforced: true,
      email: "a@example.test",
      canDisable: true,
      ...over,
    }),
  );

it("[CO-2FA-001] turning two-step login off needs the password and a fresh emailed code, and posts them with the challenge id", async () => {
  server.use(status({}));
  const send = captureRequests("post", endpoints.twoFactorSettingsSendCode, {
    challengeId: "22222222-2222-4222-8222-222222222222",
  });
  const save = captureRequests("patch", endpoints.twoFactorSettings, {});
  const { user } = renderWithProviders(<Page />);
  const toggle = await screen.findByRole("switch", { name: "Two-step login" });
  expect(toggle).toBeChecked();
  await user.click(toggle);
  const dialog = await screen.findByRole("dialog");
  await within(dialog).findByText("We emailed you a 6-digit code.");
  expect(send.calls).toHaveLength(1);
  await user.type(within(dialog).getByLabelText("Password"), "my-password");
  await user.type(within(dialog).getByLabelText("Code"), "246810");
  await user.click(within(dialog).getByRole("button", { name: "Confirm" }));
  await screen.findByText("Two-step login updated.");
  expect(save.calls[0].body).toEqual({
    enabled: false,
    password: "my-password",
    challengeId: "22222222-2222-4222-8222-222222222222",
    code: "246810",
  });
});

it("[CO-2FA-002] an Admin whose two-step login is forced on cannot switch it off", async () => {
  server.use(status({ forced: true, canDisable: false }));
  renderWithProviders(<Page />);
  expect(await screen.findByText("Always on for your account")).toBeVisible();
  expect(screen.getByRole("switch", { name: "Two-step login" })).toBeDisabled();
});

it("[CO-2FA-003] an unconfirmed email offers confirmation; with no mail on the server it says so and offers nothing", async () => {
  server.use(
    status({ emailConfirmed: false, enforced: false, emailConfigured: false }),
  );
  renderWithProviders(<Page />);
  expect(await screen.findByText(/cannot send email yet/)).toBeVisible();
  expect(
    screen.getByRole("button", { name: "Confirm my email" }),
  ).toBeDisabled();
});
