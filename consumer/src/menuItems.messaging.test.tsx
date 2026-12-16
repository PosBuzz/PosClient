import { describe, expect, it } from "vitest";
import { MENU_ITEMS, visibleMenuItems } from "./menuItems";
import { featureHelpers } from "./hooks/usePlanFeatures";

const keysOf = (items: ReturnType<typeof visibleMenuItems>) =>
  items.flatMap((i) => [i.key, ...(i.children?.map((c) => c.key) ?? [])]);
const withSms = featureHelpers([
  { key: "messaging.sms", label: "SMS", limit: null },
]);

describe("Messaging menu", () => {
  it("[CO-SMS-012] is hidden when the plan lacks messaging.sms, or the features have not loaded", () => {
    const all = ["messaging.view", "messaging.send", "messaging.settings"];
    expect(keysOf(visibleMenuItems(MENU_ITEMS, all))).not.toContain(
      "/messaging",
    );
    expect(
      keysOf(visibleMenuItems(MENU_ITEMS, all, featureHelpers([]))),
    ).not.toContain("/messaging-menu");
  });

  it("[CO-SMS-013] shows only the entries the role has a permission for", () => {
    const keys = keysOf(
      visibleMenuItems(MENU_ITEMS, ["messaging.view"], withSms),
    );
    expect(keys).toContain("/messaging");
    expect(keys).toContain("/messaging/log");
    expect(keys).not.toContain("/messaging/send");
    expect(keys).not.toContain("/messaging/settings");
    expect(
      keysOf(visibleMenuItems(MENU_ITEMS, ["sales"], withSms)),
    ).not.toContain("/messaging-menu");
  });
});

describe("Messaging menu for an email-only plan", () => {
  const emailOnly = featureHelpers([
    { key: "messaging.email", label: "Email", limit: null },
    { key: "campaigns", label: "Campaigns", limit: null },
  ]);
  const all = [
    "messaging.view",
    "messaging.send",
    "messaging.settings",
    "campaigns.view",
  ];
  it("[CO-SMS-014] shows the campaign pages and Templates, and hides the SMS-only pages", () => {
    const keys = keysOf(visibleMenuItems(MENU_ITEMS, all, emailOnly));
    expect(keys).toEqual(
      expect.arrayContaining([
        "/messaging-menu",
        "/messaging/campaigns",
        "/messaging/audiences",
        "/messaging/automations",
        "/messaging/promo-codes",
        "/messaging/campaign-results",
        "/messaging/templates",
      ]),
    );
    for (const sms of [
      "/messaging",
      "/messaging/send",
      "/messaging/log",
      "/messaging/sender-ids",
      "/messaging/settings",
    ]) {
      expect(keys).not.toContain(sms);
    }
  });

  it("[CO-INV-020] Digital invoice shows on an email-only plan (the invoice goes by email), and on an SMS-only plan; it is hidden with neither", () => {
    expect(keysOf(visibleMenuItems(MENU_ITEMS, all, emailOnly))).toContain(
      "/messaging/invoice",
    );
    expect(keysOf(visibleMenuItems(MENU_ITEMS, all, withSms))).toContain(
      "/messaging/invoice",
    );
    expect(
      keysOf(visibleMenuItems(MENU_ITEMS, all, featureHelpers([]))),
    ).not.toContain("/messaging/invoice");
  });

  it("[CO-SMS-015] an SMS-only plan keeps every SMS page and has no campaign pages without the campaigns feature", () => {
    const keys = keysOf(visibleMenuItems(MENU_ITEMS, all, withSms));
    expect(keys).toEqual(
      expect.arrayContaining([
        "/messaging",
        "/messaging/send",
        "/messaging/log",
        "/messaging/templates",
        "/messaging/sender-ids",
        "/messaging/settings",
        "/messaging/invoice",
      ]),
    );
    expect(keys).not.toContain("/messaging/campaigns");
  });
});

describe("Campaign menu entries", () => {
  const withBoth = featureHelpers([
    { key: "messaging.sms", label: "SMS", limit: null },
    { key: "campaigns", label: "Campaigns", limit: null },
  ]);
  it("[CO-CAMP-070] campaign entries need the campaigns feature as well as a permission", () => {
    const view = ["messaging.view", "campaigns.view"];
    expect(keysOf(visibleMenuItems(MENU_ITEMS, view, withBoth))).toEqual(
      expect.arrayContaining([
        "/messaging/campaigns",
        "/messaging/audiences",
        "/messaging/automations",
        "/messaging/promo-codes",
        "/messaging/campaign-results",
        "/messaging/templates",
      ]),
    );
    const smsOnly = keysOf(visibleMenuItems(MENU_ITEMS, view, withSms));
    expect(smsOnly).toContain("/messaging/templates");
    expect(smsOnly).not.toContain("/messaging/campaigns");
    expect(smsOnly).not.toContain("/messaging/promo-codes");
  });

  it("[CO-CAMP-071] without a campaigns permission none of them show", () => {
    const keys = keysOf(
      visibleMenuItems(MENU_ITEMS, ["messaging.view"], withBoth),
    );
    expect(keys).not.toContain("/messaging/campaigns");
    expect(keys).not.toContain("/messaging/automations");
  });
});
