/** Groups of consumer permissions in the plan editor, in display order (mirrors the server's `module` values). */
export const PERMISSION_MODULES: ReadonlyArray<{
  key: string;
  label: string;
}> = [
  { key: "POS", label: "Point of sale" },
  { key: "ONLINE_STORE", label: "Online Store" },
  { key: "MESSAGING", label: "Messaging" },
  { key: "CAMPAIGNS", label: "Campaigns" },
  { key: "SECURITY", label: "Security" },
];

export const moduleLabel = (key: string) =>
  PERMISSION_MODULES.find((module) => module.key === key)?.label ?? key;
