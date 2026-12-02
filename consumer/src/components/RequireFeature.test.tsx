import { render, screen } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { http } from "msw";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it } from "vitest";
import { endpoints } from "../api/endpoints";
import { useAuthStore } from "../stores/authStore";
import { API, ok } from "../test/msw/api";
import { server } from "../test/msw/server";
import { testQueryClient } from "../test/query-clients";
import RequireFeature from "./RequireFeature";

function renderGuard(feature: string | string[] = "messaging.sms") {
  return render(
    <QueryClientProvider client={testQueryClient()}>
      <MemoryRouter initialEntries={["/messaging"]}>
        <Routes>
          <Route path="/" element={<div>home</div>} />
          <Route
            path="/messaging"
            element={
              <RequireFeature feature={feature}>
                <div>messaging page</div>
              </RequireFeature>
            }
          />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("RequireFeature", () => {
  beforeEach(() =>
    useAuthStore.setState({ isAuthenticated: true, isAuthLoading: false }),
  );

  it("[CO-SMS-010] shows the page when the plan has the feature", async () => {
    server.use(
      http.get(`${API}${endpoints.features}`, () =>
        ok({ features: [{ key: "messaging.sms", label: "SMS", limit: null }] }),
      ),
    );
    renderGuard();
    expect(await screen.findByText("messaging page")).toBeInTheDocument();
  });

  it("[CO-SMS-011] sends the shop home when the plan lacks the feature, and waits while it loads", async () => {
    server.use(
      http.get(`${API}${endpoints.features}`, () => ok({ features: [] })),
    );
    renderGuard();
    expect(screen.queryByText("messaging page")).not.toBeInTheDocument();
    expect(await screen.findByText("home")).toBeInTheDocument();
  });

  it("[CO-SMS-016] with several features, any one is enough", async () => {
    server.use(
      http.get(`${API}${endpoints.features}`, () =>
        ok({
          features: [{ key: "messaging.email", label: "Email", limit: null }],
        }),
      ),
    );
    renderGuard(["messaging.sms", "messaging.email"]);
    expect(await screen.findByText("messaging page")).toBeInTheDocument();
  });

  it("[CO-SMS-017] with several features and none held, the shop is sent home", async () => {
    server.use(
      http.get(`${API}${endpoints.features}`, () => ok({ features: [] })),
    );
    renderGuard(["messaging.sms", "messaging.email"]);
    expect(await screen.findByText("home")).toBeInTheDocument();
  });
});
