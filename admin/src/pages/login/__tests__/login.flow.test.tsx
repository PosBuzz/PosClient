import { screen, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { Route, Routes } from "react-router-dom";
import { expect, it } from "vitest";
import { endpoints } from "../../../api/endpoints";
import { AuthLoader } from "../../../components/AuthLoader";
import { authUser } from "../../../test/msw/contracts";
import { API, ok } from "../../../test/msw/api";
import { captureRequests } from "../../../test/msw/capture";
import { server } from "../../../test/msw/server";
import { renderWithProviders } from "../../../test/render";
import Page from "../index";

it("[AD-FLOW-LOGIN-001] fetches CSRF, logs in, loads auth and redirects home", async () => {
  const order: string[] = [];
  let loggedIn = false;
  server.use(
    http.get(`${API}${endpoints.csrfToken}`, () => {
      order.push("csrf");
      return ok({ csrfToken: "login-csrf" });
    }),
    http.get(`${API}${endpoints.getMe}`, () => {
      order.push("auth");
      return loggedIn
        ? ok({ user: authUser })
        : new HttpResponse(null, { status: 500 });
    }),
    http.post(`${API}${endpoints.login}`, async ({ request }) => {
      order.push("login");
      expect(request.headers.get("x-csrf-token")).toBe("login-csrf");
      expect(await request.json()).toEqual({
        email: "admin@example.test",
        password: "PosBuzz!234",
      });
      loggedIn = true;
      return ok({});
    }),
  );
  const { user } = renderWithProviders(
    <>
      <AuthLoader />
      <Routes>
        <Route path="/login" element={<Page />} />
        <Route path="/" element={<span>Admin home</span>} />
      </Routes>
    </>,
    { route: "/login", user: null },
  );
  await waitFor(() => expect(order).toContain("auth"));
  await user.type(screen.getByLabelText("Email"), "admin@example.test");
  await user.type(screen.getByLabelText("Password"), "PosBuzz!234");
  await user.click(screen.getByRole("button", { name: "Login" }));
  await screen.findByText("Admin home");
  expect(order).toEqual(["csrf", "auth", "login", "auth"]);
});

it("[AD-FLOW-LOGIN-002] wrong credentials show the server message without refreshing", async () => {
  let refreshes = 0;
  server.use(
    http.post(`${API}${endpoints.login}`, () =>
      HttpResponse.json(
        { message: "Invalid email or password" },
        { status: 401 },
      ),
    ),
    http.post(`${API}${endpoints.refreshToken}`, () => {
      refreshes++;
      return ok({});
    }),
  );
  const { user } = renderWithProviders(<Page />, {
    user: null,
    route: "/login",
  });
  await user.type(screen.getByLabelText("Email"), "admin@example.test");
  await user.type(screen.getByLabelText("Password"), "bad");
  await user.click(screen.getByRole("button", { name: "Login" }));
  await screen.findByText("Invalid email or password");
  expect(refreshes).toBe(0);
  expect(screen.getByRole("button", { name: "Login" })).toBeEnabled();
});

it("[AD-ERR-025] an inactive account shows the server's 403 message", async () => {
  const message = "Your account is not active. Please contact support.";
  server.use(
    http.post(`${API}${endpoints.login}`, () =>
      HttpResponse.json({ message }, { status: 403 }),
    ),
  );
  const { user } = renderWithProviders(<Page />, {
    user: null,
    route: "/login",
  });
  await user.type(screen.getByLabelText("Email"), "admin@example.test");
  await user.type(screen.getByLabelText("Password"), "secret");
  await user.click(screen.getByRole("button", { name: "Login" }));
  expect(await screen.findByText(message)).toBeInTheDocument();
});

it("[AD-ERR-026] an unreachable server is explained", async () => {
  server.use(http.post(`${API}${endpoints.login}`, () => HttpResponse.error()));
  const { user } = renderWithProviders(<Page />, {
    user: null,
    route: "/login",
  });
  await user.type(screen.getByLabelText("Email"), "admin@example.test");
  await user.type(screen.getByLabelText("Password"), "secret");
  await user.click(screen.getByRole("button", { name: "Login" }));
  expect(
    await screen.findByText(
      "Can't reach the server. Check your connection and try again.",
    ),
  ).toBeInTheDocument();
});

it("[AD-2FA-010] two-step login: the password step shows the code form, no session is loaded until the code is verified, and resend waits for the cooldown", async () => {
  const order: string[] = [];
  let verified = false;
  server.use(
    http.get(`${API}${endpoints.csrfToken}`, () => ok({ csrfToken: "t" })),
    http.get(`${API}${endpoints.getMe}`, () => {
      order.push("auth");
      return verified
        ? ok({ user: authUser })
        : new HttpResponse(null, { status: 401 });
    }),
    http.post(`${API}${endpoints.login}`, () => {
      order.push("login");
      return ok({ twoFactorRequired: true, challengeId: "ch-1" });
    }),
  );
  const verify = captureRequests("post", endpoints.twoFactorVerify, () => {
    verified = true;
    return HttpResponse.json({ message: "Login successful" });
  });
  const { user } = renderWithProviders(
    <>
      <AuthLoader />
      <Routes>
        <Route path="/login" element={<Page />} />
        <Route path="/" element={<span>Admin home</span>} />
      </Routes>
    </>,
    { route: "/login", user: null },
  );
  await waitFor(() => expect(order).toContain("auth"));
  await user.type(screen.getByLabelText("Email"), "admin@example.test");
  await user.type(screen.getByLabelText("Password"), "PosBuzz!234");
  await user.click(screen.getByRole("button", { name: "Login" }));
  await screen.findByText("Enter your code");
  expect(order).toEqual(["auth", "login"]);
  expect(
    screen.getByRole("button", { name: /Send a new code in \d+s/ }),
  ).toBeDisabled();
  await user.type(screen.getByLabelText("Code"), "654321");
  await user.click(screen.getByRole("button", { name: "Verify" }));
  await screen.findByText("Admin home");
  expect(verify.calls[0].body).toEqual({ challengeId: "ch-1", code: "654321" });
  expect(order).toEqual(["auth", "login", "auth"]);
});

it("[AD-2FA-011] a wrong code shows the server message, keeps the code form, and Back returns to the password form", async () => {
  server.use(
    http.post(`${API}${endpoints.login}`, () =>
      ok({ twoFactorRequired: true, challengeId: "ch-2" }),
    ),
    http.post(`${API}${endpoints.twoFactorVerify}`, () =>
      HttpResponse.json(
        { statusCode: 401, message: "The code is wrong or has expired." },
        { status: 401 },
      ),
    ),
  );
  const { user } = renderWithProviders(<Page />, {
    user: null,
    route: "/login",
  });
  await user.type(screen.getByLabelText("Email"), "admin@example.test");
  await user.type(screen.getByLabelText("Password"), "x");
  await user.click(screen.getByRole("button", { name: "Login" }));
  await user.type(await screen.findByLabelText("Code"), "000000");
  await user.click(screen.getByRole("button", { name: "Verify" }));
  expect(
    await screen.findByText("The code is wrong or has expired."),
  ).toBeVisible();
  expect(screen.getByLabelText("Code")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Back" }));
  expect(screen.getByLabelText("Password")).toBeVisible();
});

it("[AD-2FA-012] a staging code of 5 digits (FIXED_OTP_CODE, D-140) is sent to the server, while a 3-digit entry is stopped with the usual message", async () => {
  server.use(
    http.post(`${API}${endpoints.login}`, () =>
      ok({ twoFactorRequired: true, challengeId: "ch-3" }),
    ),
  );
  const verify = captureRequests("post", endpoints.twoFactorVerify, {
    message: "Login successful",
  });
  const { user } = renderWithProviders(<Page />, {
    user: null,
    route: "/login",
  });
  await user.type(screen.getByLabelText("Email"), "admin@example.test");
  await user.type(screen.getByLabelText("Password"), "x");
  await user.click(screen.getByRole("button", { name: "Login" }));
  await user.type(await screen.findByLabelText("Code"), "123");
  await user.click(screen.getByRole("button", { name: "Verify" }));
  expect(await screen.findByText("The code is 6 digits.")).toBeVisible();
  expect(verify.calls).toHaveLength(0);
  await user.type(screen.getByLabelText("Code"), "45");
  await user.click(screen.getByRole("button", { name: "Verify" }));
  await waitFor(() => expect(verify.calls).toHaveLength(1));
  expect(verify.calls[0].body).toEqual({ challengeId: "ch-3", code: "12345" });
});
