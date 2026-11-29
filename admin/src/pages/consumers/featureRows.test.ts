import { describe, expect, it } from "vitest";
import { responseContract } from "../../test/contracts/load";
import {
  buildFeatureRows,
  limitText,
  type ConsumerFeaturesResponse,
} from "./featureRows";

const base = () =>
  structuredClone(
    responseContract<ConsumerFeaturesResponse>(
      "admin-consumer-feature-overrides",
    ),
  );
const rowOf = (data: ConsumerFeaturesResponse, key: string) =>
  buildFeatureRows(data).find((row) => row.definition.key === key)!;

describe("buildFeatureRows", () => {
  it("[AD-FEAT-001] every registered feature gets the plan's value, the shop's override and the effective value with its source", () => {
    const data = base();
    const rows = buildFeatureRows(data);
    expect(rows).toHaveLength(data.definitions.length);

    const products = rowOf(data, "online_store.products");
    expect(products.plan).toEqual({ included: true, limit: 500 });
    expect(products.override).toBeNull();
    expect(products.effective).toEqual({
      on: true,
      limit: 500,
      source: "plan",
    });

    // an add-on: the plan lacks it, an override gives it
    const sms = rowOf(data, "messaging.sms");
    expect(sms.plan.included).toBe(false);
    expect(sms.override?.reason).toBe("C4 trial");
    expect(sms.effective).toEqual({
      on: true,
      limit: null,
      source: "override",
    });

    // neither the plan nor an override
    const campaigns = rowOf(data, "campaigns");
    expect(campaigns.plan.included).toBe(false);
    expect(campaigns.override).toBeNull();
    expect(campaigns.effective).toEqual({
      on: false,
      limit: null,
      source: "none",
    });
  });

  it("[AD-FEAT-002] an override that switches a plan feature off, and an expired one, are shown as the server resolved them", () => {
    const data = base();
    data.overrides.push({
      ...data.overrides[0],
      id: 2,
      feature_key: "online_store",
      enabled: false,
      reason: "Abuse",
    });
    data.effective = data.effective.filter((f) => f.key !== "online_store");
    const off = rowOf(data, "online_store");
    expect(off.plan.included).toBe(true);
    expect(off.override?.enabled).toBe(false);
    expect(off.effective.on).toBe(false);

    // expired: the row is still listed, the plan decides again
    data.overrides[1] = { ...data.overrides[1], expired: true };
    data.effective.push({ key: "online_store", limit: null, source: "plan" });
    const expired = rowOf(data, "online_store");
    expect(expired.override?.expired).toBe(true);
    expect(expired.effective).toEqual({
      on: true,
      limit: null,
      source: "plan",
    });
  });

  it("[AD-FEAT-003] limits are worded only for features that take one", () => {
    const data = base();
    const products = rowOf(data, "online_store.products").definition;
    const plain = rowOf(data, "campaigns").definition;
    expect(limitText(products, 500)).toBe("limit 500");
    expect(limitText(products, null)).toBe("unlimited");
    expect(limitText(plain, null)).toBe("");
  });
});
