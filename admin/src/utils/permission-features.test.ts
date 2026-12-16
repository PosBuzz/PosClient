import { describe, expect, it } from "vitest";
import { permissionAvailable } from "./permission-features";

describe("permissionAvailable", () => {
  it("[AD-PGRP-001] a permission with no feature is always available; a one-feature permission needs that feature", () => {
    expect(permissionAvailable({ feature_key: null }, [])).toBe(true);
    expect(permissionAvailable({ feature_key: "online_store" }, [])).toBe(
      false,
    );
    expect(
      permissionAvailable({ feature_key: "online_store" }, ["online_store"]),
    ).toBe(true);
  });

  it("[AD-PGRP-002] an any-of permission is available with either feature and not with neither", () => {
    const messaging = {
      feature_key: "messaging.sms",
      alt_feature_keys: ["messaging.email"],
    };
    expect(permissionAvailable(messaging, ["messaging.sms"])).toBe(true);
    expect(permissionAvailable(messaging, ["messaging.email"])).toBe(true);
    expect(permissionAvailable(messaging, new Set(["campaigns"]))).toBe(false);
    expect(
      permissionAvailable({ ...messaging, alt_feature_keys: null }, [
        "messaging.email",
      ]),
    ).toBe(false);
  });
});
