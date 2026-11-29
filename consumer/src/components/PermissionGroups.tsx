import { Card, Checkbox, Space, Tag, Typography } from "antd";
import { useMemo } from "react";
import { PERMISSION_MODULES } from "../constants/planFeatures";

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
}

interface Props {
  options: PermissionOption[];
  value?: number[];
  onChange?: (ids: number[]) => void;
  /** Longer text and "gives access to" chips for permissions that have them (the POS guide) */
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
  const toggle = (ids: number[], on: boolean) => {
    const next = new Set(selected);
    ids.forEach((id) => (on ? next.add(id) : next.delete(id)));
    onChange?.([...next]);
  };

  if (!options.length) {
    return (
      <Text type="secondary">Permissions will appear once they load.</Text>
    );
  }

  return (
    <Space direction="vertical" size={12} style={{ width: "100%" }}>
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
