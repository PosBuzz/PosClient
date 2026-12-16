import { http } from "msw";
import { endpoints } from "../../api/endpoints";
import { API, ok } from "./api";
import { fixtures } from "./contracts";
export const defaultHandlers = [
  http.get(`${API}${endpoints.csrfToken}`, () => ok(fixtures.csrf)),
  http.get(`${API}${endpoints.twoFactorStatus}`, () =>
    ok({
      enabled: true,
      forced: false,
      emailConfirmed: true,
      emailConfigured: true,
      enforced: true,
      email: "person@example.test",
      canDisable: true,
    }),
  ),
  // The sidebar asks for the shop's plan features once signed in; tests that need features override this
  http.get(`${API}${endpoints.features}`, () => ok({ features: [] })),
  http.get(`${API}${endpoints.getMe}`, () => ok(fixtures.authClient)),
  http.get(`${API}${endpoints.validateSubdomain}`, () =>
    ok(fixtures.subdomain),
  ),
];
