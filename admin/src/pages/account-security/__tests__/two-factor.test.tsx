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
      forced: true,
      emailConfirmed: true,
      emailConfigured: true,
      enforced: true,
      email: "a@example.test",
      canDisable: false,
      ...over,
    }),
  );

it("[AD-2FA-001] a super-admin sees two-step login as always on, with no way to turn it off", async () => {
  server.use(status({}));
  renderWithProviders(<Page />);
  expect(await screen.findByText("Always on for your account")).toBeVisible();
  expect(screen.getByRole("switch", { name: "Two-step login" })).toBeDisabled();
});

it("[AD-2FA-002] an unconfirmed email is confirmed with an emailed code, which is sent once and posted with its challenge id", async () => {
  server.use(status({ emailConfirmed: false, enforced: false }));
  const send = captureRequests("post", endpoints.twoFactorEmailSendCode, {
    challengeId: "11111111-1111-4111-8111-111111111111",
  });
  const confirm = captureRequests("post", endpoints.twoFactorEmailConfirm, {});
  const { user } = renderWithProviders(<Page />);
  await user.click(
    await screen.findByRole("button", { name: "Confirm my email" }),
  );
  const dialog = await screen.findByRole("dialog");
  await within(dialog).findByText("We emailed you a 6-digit code.");
  expect(send.calls).toHaveLength(1);
  await user.type(within(dialog).getByLabelText("Code"), "123456");
  await user.click(within(dialog).getByRole("button", { name: "Confirm" }));
  await screen.findByText("Email confirmed.");
  expect(confirm.calls[0].body).toEqual({
    challengeId: "11111111-1111-4111-8111-111111111111",
    code: "123456",
  });
});

it("[AD-2FA-003] a code that is not 6 digits is stopped in the form and nothing is posted", async () => {
  server.use(status({ emailConfirmed: false, enforced: false }));
  captureRequests("post", endpoints.twoFactorEmailSendCode, {
    challengeId: "c1",
  });
  const confirm = captureRequests("post", endpoints.twoFactorEmailConfirm, {});
  const { user } = renderWithProviders(<Page />);
  await user.click(
    await screen.findByRole("button", { name: "Confirm my email" }),
  );
  const dialog = await screen.findByRole("dialog");
  await within(dialog).findByText("We emailed you a 6-digit code.");
  await user.type(within(dialog).getByLabelText("Code"), "12ab");
  await user.click(within(dialog).getByRole("button", { name: "Confirm" }));
  await within(dialog).findByText("The code is 6 digits.");
  expect(confirm.calls).toHaveLength(0);
});
