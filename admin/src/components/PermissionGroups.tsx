import {
  CheckCircleOutlined,
  ExclamationCircleOutlined,
} from "@ant-design/icons";
import { Alert, Button, Card, Checkbox, Space, Tag, Typography } from "antd";
import { useMemo, useState } from "react";
import {
  affectedByRemoval,
  dependentsToRemove,
  findMissing,
  missingFeatureKeys,
  withRequired,
  type Affected,
  type DepOption,
  type Requires,
} from "../utils/permission-requirements";
import {
  PERMISSION_MODULES,
  moduleLabel,
} from "../constants/permissionModules";

const { Text } = Typography;

/** One permission row as GET /admin/plans/permissions returns it. */
export interface PermissionRow {
  id: number;
  action: string;
  module: string;
  label: string | null;
  description: string | null;
  /** The plan feature this permission needs; null = always available */
  feature_key: string | null;
  /** More features that also unlock it: it needs `feature_key` OR any of these (messaging: SMS or email) */
  alt_feature_keys?: string[] | null;
  /** What the permission needs (other permissions, plan features) and why (D-130) */
  requires?: Requires | null;
}

interface Props {
  /** The permissions offered (those whose feature the plan has) */
  options: PermissionRow[];
  /** Every permission, so a requirement that is hidden for want of its feature can still be named and added */
  allOptions?: PermissionRow[];
  /** The plan's feature keys: a permission that needs one the plan lacks is flagged */
  heldFeatures?: string[];
  value?: number[];
  onChange?: (ids: number[]) => void;
  /** Add plan features that the required permissions need (the plan maker turns them on) */
  onAddFeatures?: (keys: string[]) => void;
}

/** Permissions as checkboxes grouped by module, with a readable label and description. */
export default function PermissionGroups({
  options,
  allOptions,
  heldFeatures,
  value = [],
  onChange,
  onAddFeatures,
}: Props) {
  const groups = useMemo(() => {
    const byModule = new Map<string, PermissionRow[]>();
    for (const option of options) {
      byModule.set(option.module, [
        ...(byModule.get(option.module) ?? []),
        option,
      ]);
    }
    const known = PERMISSION_MODULES.map((m) => m.key);
    const name = (option: PermissionRow) => option.label || option.action;
    return [
      ...known.filter((key) => byModule.has(key)),
      ...[...byModule.keys()].filter((key) => !known.includes(key)),
    ].map((key) => ({
      key,
      // alphabetical by readable name, so a group reads the same whatever order the server lists it in
      options: [...(byModule.get(key) ?? [])].sort((a, b) =>
        name(a).localeCompare(name(b)),
      ),
    }));
  }, [options]);

  const selected = new Set(value);
  const rows = allOptions ?? options;
  const depOptions: DepOption[] = useMemo(
    () =>
      rows.map((o) => ({
        id: o.id,
        action: o.action,
        title: o.label || o.action,
        requires: o.requires,
      })),
    [rows],
  );
  const titleOf = new Map(depOptions.map((o) => [o.id, o.title]));
  const missing = findMissing(depOptions, value, heldFeatures);
  const [unticked, setUnticked] = useState<{
    id: number;
    affected: Affected[];
  } | null>(null);

  const toggle = (ids: number[], on: boolean) => {
    const next = new Set(selected);
    ids.forEach((id) => (on ? next.add(id) : next.delete(id)));
    onChange?.([...next]);
    if (ids.length === 1 && !on) {
      const affected = affectedByRemoval(depOptions, [...next], ids[0]).filter(
        (a) => a.optionId !== ids[0],
      );
      setUnticked(affected.length ? { id: ids[0], affected } : null);
    } else {
      setUnticked(null);
    }
  };
  const addRequired = () => {
    const ids = withRequired(depOptions, value, heldFeatures);
    onChange?.(ids);
    if (onAddFeatures && heldFeatures) {
      // the features the new selection needs: the table's extra ones, and each permission's own
      const keys = new Set(
        missingFeatureKeys(findMissing(depOptions, ids, heldFeatures)),
      );
      for (const row of rows) {
        if (!ids.includes(row.id) || !row.feature_key) continue;
        const needs = [row.feature_key, ...(row.alt_feature_keys ?? [])];
        if (!needs.some((k) => heldFeatures.includes(k) || keys.has(k))) {
          keys.add(row.feature_key);
        }
      }
      if (keys.size) onAddFeatures([...keys]);
    }
    setUnticked(null);
  };
  const fixable = missing.some(
    (m) => m.fix.length || (m.kind === "feature" && onAddFeatures),
  );

  if (!options.length) {
    return (
      <Text type="secondary">Permissions will appear once they load.</Text>
    );
  }

  return (
    <Space direction="vertical" size={12} style={{ width: "100%" }}>
      {unticked ? (
        <Alert
          type="warning"
          showIcon
          role="status"
          data-testid="untick-affects"
          message={`Unticking "${titleOf.get(unticked.id)}" affects ${unticked.affected.length} other permission${unticked.affected.length === 1 ? "" : "s"}`}
          description={
            <ul style={{ margin: 0, paddingLeft: 18 }}>
              {unticked.affected.map((a) => (
                <li key={a.optionId}>{a.message}</li>
              ))}
            </ul>
          }
          action={
            <Space direction="vertical" size={4}>
              <Button
                size="small"
                onClick={() => {
                  const drop = new Set(
                    dependentsToRemove(
                      depOptions,
                      [...value, unticked.id],
                      unticked.id,
                    ),
                  );
                  onChange?.(value.filter((id) => !drop.has(id)));
                  setUnticked(null);
                }}
              >
                Also untick them
              </Button>
              <Button
                size="small"
                onClick={() => {
                  onChange?.([...value, unticked.id]);
                  setUnticked(null);
                }}
              >
                Keep it ticked
              </Button>
            </Space>
          }
        />
      ) : null}
      {missing.length ? (
        <Alert
          type="error"
          showIcon
          role="alert"
          data-testid="missing-requirements"
          message="Some ticked permissions are missing what they need"
          description={
            <ul style={{ margin: 0, paddingLeft: 18 }}>
              {missing.map((m) => (
                <li key={`${m.optionId}|${m.message}`}>{m.message}</li>
              ))}
            </ul>
          }
          action={
            fixable ? (
              <Button size="small" type="primary" onClick={addRequired}>
                {onAddFeatures
                  ? "Add required permissions and features"
                  : "Add required permissions"}
              </Button>
            ) : undefined
          }
        />
      ) : null}
      {groups.map((group) => {
        const ids = group.options.map((option) => option.id);
        const count = ids.filter((id) => selected.has(id)).length;
        return (
          <Card
            key={group.key}
            size="small"
            data-testid={`permission-group-${group.key}`}
            title={
              <Checkbox
                checked={count === ids.length}
                indeterminate={count > 0 && count < ids.length}
                onChange={(event) => toggle(ids, event.target.checked)}
                aria-label={`Select all ${moduleLabel(group.key)} permissions`}
              >
                {moduleLabel(group.key)}
              </Checkbox>
            }
            extra={
              <Text type="secondary">
                {count} of {ids.length}
              </Text>
            }
          >
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fill, minmax(220px, 1fr))",
                gap: 12,
              }}
            >
              {group.options.map((option) => (
                <div key={option.id}>
                  <Checkbox
                    checked={selected.has(option.id)}
                    onChange={(event) =>
                      toggle([option.id], event.target.checked)
                    }
                  >
                    <Text strong>{option.label || option.action}</Text>
                  </Checkbox>
                  {option.description ? (
                    <div style={{ marginLeft: 24 }}>
                      <Text type="secondary" style={{ fontSize: 12 }}>
                        {option.description}
                      </Text>
                    </div>
                  ) : null}
                  {selected.has(option.id) &&
                  (option.requires?.permissions.length ||
                    option.requires?.features.length) ? (
                    <ul
                      style={{
                        margin: "4px 0 0 24px",
                        padding: 0,
                        listStyle: "none",
                        fontSize: 12,
                      }}
                      aria-label={`What ${option.label || option.action} needs`}
                    >
                      {option.requires.permissions.map((r) => {
                        const met = r.any_of.some((a) =>
                          rows.some(
                            (o) => o.action === a && selected.has(o.id),
                          ),
                        );
                        return (
                          <li key={r.any_of.join("|")}>
                            <Text type="secondary">
                              Needs{" "}
                              {r.labels.length === 1
                                ? r.labels[0]
                                : `one of ${r.labels.join(" or ")}`}
                              . {r.reason}{" "}
                            </Text>
                            {met ? (
                              <Text type="success">
                                <CheckCircleOutlined /> Included
                              </Text>
                            ) : (
                              <Text type="danger" strong>
                                <ExclamationCircleOutlined /> Missing
                              </Text>
                            )}
                          </li>
                        );
                      })}
                      {option.requires.features.map((r) => {
                        const met = (heldFeatures ?? []).some((k) =>
                          r.any_of.includes(k),
                        );
                        return (
                          <li key={`f-${r.any_of.join("|")}`}>
                            <Text type="secondary">
                              Needs the plan feature {r.labels.join(" or ")}.{" "}
                              {r.reason}{" "}
                            </Text>
                            {met ? (
                              <Text type="success">
                                <CheckCircleOutlined /> In the plan
                              </Text>
                            ) : (
                              <Text type="danger" strong>
                                <ExclamationCircleOutlined /> Not in the plan
                              </Text>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  ) : null}
                  {option.module !== "POS" ? (
                    <div style={{ marginLeft: 24, marginTop: 2 }}>
                      <Tag style={{ fontSize: 11 }}>{option.action}</Tag>
                    </div>
                  ) : null}
                </div>
              ))}
            </div>
          </Card>
        );
      })}
    </Space>
  );
}
