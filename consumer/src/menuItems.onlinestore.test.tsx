import { describe, expect, it } from "vitest";
import { featureHelpers } from "./hooks/usePlanFeatures";
import { MENU_ITEMS, visibleMenuItems } from "./menuItems";

const keysOf = (items: ReturnType<typeof visibleMenuItems>) =>
  items.flatMap((i) => [i.key, ...(i.children?.map((c) => c.key) ?? [])]);
const withStore = featureHelpers([
  { key: "online_store", label: "Online Store", limit: null },
]);

describe("Online Store menu", () => {
  it("[CO-OS-060] is hidden without the plan feature, while features load, or without an online-store permission", () => {
    const perms = ["online_store.view"];
    expect(keysOf(visibleMenuItems(MENU_ITEMS, perms))).not.toContain(
      "/online-store-menu",
    );
    expect(
      keysOf(visibleMenuItems(MENU_ITEMS, perms, featureHelpers([]))),
    ).not.toContain("/online-store-menu");
    expect(
      keysOf(visibleMenuItems(MENU_ITEMS, ["sales"], withStore)),
    ).not.toContain("/online-store-menu");
  });

  it("[CO-OS-061] shows the four pages to someone who can view the Online Store", () => {
    expect(
      keysOf(visibleMenuItems(MENU_ITEMS, ["online_store.view"], withStore)),
    ).toEqual(
      expect.arrayContaining([
        "/online-store-menu",
        "/online-store/products",
        "/online-store/collections",
        "/online-store/storefront",
        "/online-store/settings",
      ]),
    );
  });

  it("[CO-PAY-030] shows Payments only to someone who holds the payments permission", () => {
    expect(
      keysOf(visibleMenuItems(MENU_ITEMS, ["online_store.view"], withStore)),
    ).not.toContain("/online-store/payments");
    expect(
      keysOf(
        visibleMenuItems(
          MENU_ITEMS,
          ["online_store.view", "online_store.payments"],
          withStore,
        ),
      ),
    ).toContain("/online-store/payments");
  });

  it("[CO-OS-062] offers SEO & Google only to someone with its permission", () => {
    expect(
      keysOf(visibleMenuItems(MENU_ITEMS, ["online_store.view"], withStore)),
    ).not.toContain("/online-store/seo");
    expect(
      keysOf(
        visibleMenuItems(
          MENU_ITEMS,
          ["online_store.view", "online_store.seo"],
          withStore,
        ),
      ),
    ).toContain("/online-store/seo");
  });
});
