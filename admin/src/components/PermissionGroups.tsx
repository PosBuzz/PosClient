import { Card, Checkbox, Space, Tag, Typography } from "antd";
import { useMemo } from "react";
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
}

interface Props {
  options: PermissionRow[];
  value?: number[];
  onChange?: (ids: number[]) => void;
}

/** Permissions as checkboxes grouped by module, with a readable label and description. */
export default function PermissionGroups({
  options,
  value = [],
  onChange,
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
