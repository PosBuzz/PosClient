import { act, renderHook, waitFor } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { http } from "msw";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { endpoints } from "../api/endpoints";
import { useAuthStore } from "../stores/authStore";
import { responseContract } from "../test/contracts/load";
import { API, fail, ok } from "../test/msw/api";
import { server } from "../test/msw/server";
import { testQueryClient } from "../test/query-clients";
import { featureHelpers, usePlanFeatures } from "./usePlanFeatures";

const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={testQueryClient()}>
    {children}
  </QueryClientProvider>
);

describe("featureHelpers", () => {
  const features = [
    { key: "online_store", label: "Online Store", limit: null },
    {
      key: "online_store.products",
      label: "Online Store products",
      limit: 500,
    },
  ];

  it("[CO-PFEAT-001] hasFeature says whether the shop has a feature; featureLimit is null for unlimited and 0 for a feature it lacks", () => {
    const helpers = featureHelpers(features);
    expect(helpers.hasFeature("online_store")).toBe(true);
    expect(helpers.hasFeature("campaigns")).toBe(false);
    expect(helpers.featureLimit("online_store")).toBeNull();
    expect(helpers.featureLimit("online_store.products")).toBe(500);
    expect(helpers.featureLimit("campaigns")).toBe(0);
  });

  it("[CO-PFEAT-002] before the features load, nothing is available", () => {
    const helpers = featureHelpers(undefined);
    expect(helpers.features).toEqual([]);
    expect(helpers.hasFeature("online_store")).toBe(false);
  });
});

describe("usePlanFeatures", () => {
  it("[CO-PFEAT-003] reads the shop's features from the server contract once signed in", async () => {
    useAuthStore.setState({ isAuthenticated: true });
    server.use(
      http.get(`${API}${endpoints.features}`, () =>
        ok(responseContract("consumer-features")),
      ),
    );
    const { result } = renderHook(() => usePlanFeatures(), { wrapper });
    expect(result.current.hasFeature("online_store")).toBe(false);
    await waitFor(() =>
      expect(result.current.hasFeature("online_store")).toBe(true),
    );
    expect(result.current.featureLimit("online_store.products")).toBe(500);
    expect(result.current.hasFeature("messaging.sms")).toBe(false);
  });

  it("[CO-PFEAT-004] does not ask the server while signed out, and a failed request leaves every feature off", async () => {
    useAuthStore.setState({ isAuthenticated: false });
    let asked = 0;
    server.use(
      http.get(`${API}${endpoints.features}`, () => {
        asked++;
        return ok({ features: [] });
      }),
    );
    renderHook(() => usePlanFeatures(), { wrapper });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(asked).toBe(0);

    act(() => useAuthStore.setState({ isAuthenticated: true }));
    // the shared GET helper logs failed requests
    vi.spyOn(console, "error").mockImplementation(() => {});
    server.use(
      http.get(`${API}${endpoints.features}`, () => fail(500, "Boom")),
    );
    const { result } = renderHook(() => usePlanFeatures(), { wrapper });
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.hasFeature("online_store")).toBe(false);
  });
});
