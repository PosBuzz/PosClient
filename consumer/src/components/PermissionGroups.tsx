import {
  CheckCircleOutlined,
  ExclamationCircleOutlined,
} from "@ant-design/icons";
import { Alert, Button, Card, Checkbox, Space, Tag, Typography } from "antd";
import { useMemo, useState } from "react";
import { PERMISSION_MODULES } from "../constants/planFeatures";
import {
  affectedByRemoval,
  dependentsToRemove,
  findMissing,
  withRequired,
  type Affected,
  type DepOption,
  type Requires,
} from "../utils/permission-requirements";

const { Text } = Typography;

/** One permission as the server lists it for the role editor (GET /consumer/users/plan-permissions). */
export interface PermissionOption {
  /** permission id */
  value: number;
  /** the raw key, e.g. "online_store.view" */
  action: string;
  module?: string;
  title?: string;
  description?: string | null;
  feature_key?: string | null;
  /** More features that also unlock it (any of feature_key or these); the server already filtered the list */
  alt_feature_keys?: string[] | null;
  /** What the permission needs (other permissions, plan features) and why (D-130) */
  requires?: Requires | null;
}

interface Props {
  options: PermissionOption[];
  value?: number[];
  onChange?: (ids: number[]) => void;
  /** Longer text and "gives access to" chips for permissions that have them (the POS guide) */
  /** An Admin role holds everything its plan gives and is exempt from the dependency rules */
  skipRequirements?: boolean;
  extra?: (option: PermissionOption) => {
    summary?: string;
    gives?: string[];
  } | null;
}

const moduleLabel = (key: string) =>
  PERMISSION_MODULES.find((module) => module.key === key)?.label ?? key;

/**
 * Permissions as checkboxes grouped by module (Point of sale, Online Store, Messaging, ...). The server only lists
 * permissions the shop is entitled to, so a group the plan lacks never appears.
 */
export default function PermissionGroups({
  options,
  value = [],
  onChange,
  extra,
  skipRequirements = false,
}: Props) {
  const groups = useMemo(() => {
    const byModule = new Map<string, PermissionOption[]>();
    for (const option of options) {
      const key = option.module ?? "POS";
      byModule.set(key, [...(byModule.get(key) ?? []), option]);
    }
    const known = PERMISSION_MODULES.map((m) => m.key);
    const name = (option: PermissionOption) => option.title || option.action;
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
  const depOptions: DepOption[] = useMemo(
    () =>
      options.map((o) => ({
        id: o.value,
        action: o.action,
        title: o.title || o.action,
        requires: skipRequirements ? null : o.requires,
      })),
    [options, skipRequirements],
  );
  const titleOf = new Map(depOptions.map((o) => [o.id, o.title]));
  const missing = findMissing(depOptions, value);
  const [unticked, setUnticked] = useState<{
    id: number;
    affected: Affected[];
  } | null>(null);

  const toggle = (ids: number[], on: boolean) => {
    const next = new Set(selected);
    ids.forEach((id) => (on ? next.add(id) : next.delete(id)));
    onChange?.([...next]);
    if (ids.length === 1 && !on) {
      const affected = affectedByRemoval(depOptions, [...next], ids[0]);
      setUnticked(affected.length ? { id: ids[0], affected } : null);
    } else {
      setUnticked(null);
    }
  };
  const addRequired = () => {
    onChange?.(withRequired(depOptions, value));
    setUnticked(null);
  };
  const fixable = missing.some((m) => m.kind === "permission" && m.fix.length);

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
                <li key={`${m.optionId}|${m.message}`}>
                  {m.message}
                  {m.kind === "feature"
                    ? " Your plan does not include it."
                    : m.fix.length
                      ? ""
                      : " Your plan does not offer it."}
                </li>
              ))}
            </ul>
          }
          action={
            fixable ? (
              <Button size="small" type="primary" onClick={addRequired}>
                Add required permissions
              </Button>
            ) : undefined
          }
        />
      ) : null}
      {groups.map((group) => {
        const ids = group.options.map((option) => option.value);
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
                gridTemplateColumns: "repeat(auto-fill, minmax(240px, 1fr))",
                gap: 12,
              }}
            >
              {group.options.map((option) => {
                const more = extra?.(option);
                const description = more?.summary || option.description;
                return (
                  <div key={option.value}>
                    <Checkbox
                      checked={selected.has(option.value)}
                      onChange={(event) =>
                        toggle([option.value], event.target.checked)
                      }
                    >
                      <Text strong>{option.title || option.action}</Text>
                    </Checkbox>
                    {description ? (
                      <div style={{ marginLeft: 24 }}>
                        <Text type="secondary" style={{ fontSize: 12 }}>
                          {description}
                        </Text>
                      </div>
                    ) : null}
                    {selected.has(option.value) &&
                    (option.requires?.permissions.length ||
                      option.requires?.features.length) ? (
                      <ul
                        style={{
                          margin: "4px 0 0 24px",
                          padding: 0,
                          listStyle: "none",
                          fontSize: 12,
                        }}
                        aria-label={`What ${option.title || option.action} needs`}
                      >
                        {option.requires.permissions.map((r) => {
                          const met = r.any_of.some((a) =>
                            options.some(
                              (o) => o.action === a && selected.has(o.value),
                            ),
                          );
                          const on = selected.has(option.value);
                          return (
                            <li key={r.any_of.join("|")}>
                              <Text type="secondary">
                                Needs{" "}
                                {r.labels.length === 1
                                  ? r.labels[0]
                                  : `one of ${r.labels.join(" or ")}`}
                                . {r.reason}{" "}
                              </Text>
                              {on ? (
                                met ? (
                                  <Text type="success">
                                    <CheckCircleOutlined /> Included
                                  </Text>
                                ) : (
                                  <Text type="danger" strong>
                                    <ExclamationCircleOutlined /> Missing
                                  </Text>
                                )
                              ) : null}
                            </li>
                          );
                        })}
                        {option.requires.features.map((r) => (
                          <li key={`f-${r.any_of.join("|")}`}>
                            <Text type="secondary">
                              Needs the plan feature {r.labels.join(" or ")}.{" "}
                              {r.reason}{" "}
                            </Text>
                            {selected.has(option.value) ? (
                              <Text type="danger" strong>
                                <ExclamationCircleOutlined /> Not in your plan
                              </Text>
                            ) : null}
                          </li>
                        ))}
                      </ul>
                    ) : null}
                    {more?.gives?.length ? (
                      <div style={{ marginLeft: 24, marginTop: 4 }}>
                        <Space wrap size={[4, 4]}>
                          {more.gives.map((item) => (
                            <Tag color="blue" key={item}>
                              {item}
                            </Tag>
                          ))}
                        </Space>
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          </Card>
        );
      })}
    </Space>
  );
}
