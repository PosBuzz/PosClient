/**
 * Permission dependencies as the server sends them with each permission (backend/src/common/features/permission-dependencies.ts,
 * D-130): what a permission needs and why. The role maker (consumer) and the plan maker (admin) show the same sentences the
 * server refuses a save with, so keep the wording identical to `describeViolation` there.
 */
export interface RequirementDto {
  any_of: string[];
  labels: string[];
  reason: string;
}

export interface Requires {
  permissions: RequirementDto[];
  features: RequirementDto[];
}

export interface DepOption {
  id: number;
  action: string;
  title: string;
  requires?: Requires | null;
}

export interface MissingRequirement {
  optionId: number;
  action: string;
  title: string;
  kind: "permission" | "feature";
  requirement: RequirementDto;
  /** The same sentence the server answers a save with */
  message: string;
  /** Option ids that can be ticked to meet it (permissions); empty when the plan does not offer them */
  fix: number[];
}

const quote = (labels: string[]) =>
  labels.length === 1
    ? `"${labels[0]}"`
    : `one of ${labels.map((l) => `"${l}"`).join(" or ")}`;

export const describeRequirement = (
  title: string,
  kind: "permission" | "feature",
  r: RequirementDto,
) =>
  `"${title}" needs ${kind === "feature" ? "the plan feature " : ""}${quote(r.labels)}: ${r.reason}`;

/**
 * Requirements of the ticked permissions that are not met. `heldFeatures` is the plan's features (plan maker); without it
 * (role maker) every feature requirement the server sent is an unmet one: the server only sends those the shop lacks.
 */
export function findMissing(
  options: DepOption[],
  selected: number[],
  heldFeatures?: string[],
): MissingRequirement[] {
  const byId = new Map(options.map((o) => [o.id, o]));
  const byAction = new Map(options.map((o) => [o.action, o]));
  const held = new Set(selected.filter((id) => byId.has(id)));
  const heldActions = new Set([...held].map((id) => byId.get(id)!.action));
  const out: MissingRequirement[] = [];
  for (const id of held) {
    const option = byId.get(id)!;
    for (const r of option.requires?.permissions ?? []) {
      if (r.any_of.some((a) => heldActions.has(a))) continue;
      const fix = r.any_of
        .map((a) => byAction.get(a)?.id)
        .filter((x): x is number => x !== undefined);
      out.push({
        optionId: id,
        action: option.action,
        title: option.title,
        kind: "permission",
        requirement: r,
        message: describeRequirement(option.title, "permission", r),
        fix,
      });
    }
    for (const r of option.requires?.features ?? []) {
      if (heldFeatures && r.any_of.some((f) => heldFeatures.includes(f))) {
        continue;
      }
      out.push({
        optionId: id,
        action: option.action,
        title: option.title,
        kind: "feature",
        requirement: r,
        message: describeRequirement(option.title, "feature", r),
        fix: [],
      });
    }
  }
  return out;
}

/** Everything that must also be ticked (following requirements of requirements); the first alternative of an "any of" */
export function withRequired(
  options: DepOption[],
  selected: number[],
  heldFeatures?: string[],
): number[] {
  let next = [...new Set(selected)];
  for (let i = 0; i < 10; i++) {
    const missing = findMissing(options, next, heldFeatures).filter(
      (m) => m.kind === "permission" && m.fix.length,
    );
    if (!missing.length) break;
    next = [...new Set([...next, ...missing.map((m) => m.fix[0])])];
  }
  return next;
}

/** Plan features (keys) that would have to be added to meet the feature requirements of the ticked permissions */
export function missingFeatureKeys(missing: MissingRequirement[]): string[] {
  return [
    ...new Set(
      missing
        .filter((m) => m.kind === "feature")
        .map((m) => m.requirement.any_of[0]),
    ),
  ];
}

export interface Affected {
  optionId: number;
  title: string;
  reason: string;
  message: string;
}

/**
 * Ticked permissions that will lose a requirement when `removedId` is unticked (so the caller can say which, and why).
 * `selected` is the selection WITHOUT `removedId`.
 */
export function affectedByRemoval(
  options: DepOption[],
  selected: number[],
  removedId: number,
): Affected[] {
  const before = findMissing(options, [...selected, removedId]);
  const after = findMissing(options, selected);
  const had = new Set(before.map((m) => `${m.optionId}|${m.message}`));
  return after
    .filter(
      (m) => m.kind === "permission" && !had.has(`${m.optionId}|${m.message}`),
    )
    .map((m) => ({
      optionId: m.optionId,
      title: m.title,
      reason: m.requirement.reason,
      message: m.message,
    }));
}

/** The ticked permissions that depend on `removedId` and would be left without it, followed through (A needs B needs C) */
export function dependentsToRemove(
  options: DepOption[],
  selected: number[],
  removedId: number,
): number[] {
  const before = new Set(
    findMissing(options, selected).map((m) => `${m.optionId}|${m.message}`),
  );
  const removed = new Set<number>([removedId]);
  for (let i = 0; i < 10; i++) {
    const rest = selected.filter((id) => !removed.has(id));
    const fresh = findMissing(options, rest).filter(
      (m) =>
        m.kind === "permission" && !before.has(`${m.optionId}|${m.message}`),
    );
    const ids = fresh.map((m) => m.optionId).filter((id) => !removed.has(id));
    if (!ids.length) break;
    ids.forEach((id) => removed.add(id));
  }
  removed.delete(removedId);
  return [...removed];
}

/** The sentence a save is blocked with: the first missing requirements, as the server words them */
export function requirementError(missing: MissingRequirement[]): string | null {
  if (!missing.length) return null;
  const first = missing.slice(0, 3).map((m) => m.message);
  const more = missing.length - first.length;
  return `${first.join(" ")}${more > 0 ? ` (${more} more)` : ""} Tick the required permissions too.`;
}
