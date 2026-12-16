import { InputNumber, Space, Switch, Typography } from "antd";

const { Text } = Typography;

/** A feature a plan can include, as GET /admin/plans/features returns it. */
export interface FeatureDefinition {
  key: string;
  label: string;
  description: string;
  group: string;
  /** What the limit counts; absent = a plain on/off feature */
  limitLabel?: string;
}

/** What the plan form sends: one entry per included feature; limit null = unlimited. */
export interface PlanFeatureValue {
  key: string;
  limit: number | null;
}

interface Props {
  definitions: FeatureDefinition[];
  value?: PlanFeatureValue[];
  onChange?: (value: PlanFeatureValue[]) => void;
}

/** Switches (and limits) for the features a plan includes, grouped like the permissions they unlock. */
export default function FeaturesInput({
  definitions,
  value = [],
  onChange,
}: Props) {
  const groups = [...new Set(definitions.map((d) => d.group))];
  const find = (key: string) => value.find((f) => f.key === key);
  const setFeature = (key: string, entry: PlanFeatureValue | null) =>
    onChange?.([
      ...value.filter((f) => f.key !== key),
      ...(entry ? [entry] : []),
    ]);

  if (!definitions.length) {
    return <Text type="secondary">Features will appear once they load.</Text>;
  }

  return (
    <Space direction="vertical" size={14} style={{ width: "100%" }}>
      {groups.map((group) => (
        <div key={group}>
          <Text strong>{group}</Text>
          <Space
            direction="vertical"
            size={8}
            style={{ width: "100%", marginTop: 6 }}
          >
            {definitions
              .filter((d) => d.group === group)
              .map((definition) => {
                const entry = find(definition.key);
                return (
                  <div
                    key={definition.key}
                    style={{
                      display: "flex",
                      flexWrap: "wrap",
                      alignItems: "center",
                      gap: 8,
                    }}
                  >
                    <Switch
                      checked={Boolean(entry)}
                      aria-label={definition.label}
                      onChange={(on) =>
                        setFeature(
                          definition.key,
                          on ? { key: definition.key, limit: null } : null,
                        )
                      }
                    />
                    <div style={{ minWidth: 180, flex: "1 1 200px" }}>
                      <div>{definition.label}</div>
                      <Text type="secondary" style={{ fontSize: 12 }}>
                        {definition.description}
                      </Text>
                    </div>
                    {entry && definition.limitLabel ? (
                      <Space size={6}>
                        <InputNumber
                          min={0}
                          precision={0}
                          placeholder="Unlimited"
                          aria-label={`${definition.label} limit`}
                          value={entry.limit}
                          onChange={(limit) =>
                            setFeature(definition.key, {
                              key: definition.key,
                              limit: limit === null ? null : Number(limit),
                            })
                          }
                        />
                        <Text type="secondary">
                          {definition.limitLabel.replace(/ \(.*\)$/, "")}
                        </Text>
                      </Space>
                    ) : null}
                  </div>
                );
              })}
          </Space>
        </div>
      ))}
    </Space>
  );
}
