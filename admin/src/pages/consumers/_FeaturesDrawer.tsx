import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Alert,
  Button,
  Drawer,
  Popconfirm,
  Space,
  Spin,
  Tag,
  Typography,
} from "antd";
import dayjs from "dayjs";
import { useState } from "react";
import { deleteApi, get } from "../../api/http";
import { endpoints } from "../../api/endpoints";
import { useMessageStore } from "../../stores/messageStore";
import { getErrorMessage } from "../../utils/api-error";
import FeatureOverrideModal from "./_FeatureOverrideModal";
import {
  buildFeatureRows,
  limitText,
  type ConsumerFeaturesResponse,
  type FeatureRow,
} from "./featureRows";

const { Text } = Typography;
const WHEN = "DD MMM YYYY, HH:mm";

interface Props {
  consumer: { id: number; company_name?: string } | null;
  canEdit: boolean;
  onClose: () => void;
}

function OverrideText({ row }: { row: FeatureRow }) {
  const { override, definition } = row;
  if (!override) return <Text type="secondary">None</Text>;
  const until = override.expires_at
    ? `${override.expired ? "expired" : "until"} ${dayjs(override.expires_at).format(WHEN)}`
    : "no expiry";
  return (
    <Space direction="vertical" size={0}>
      <span>
        {override.enabled ? (
          <Tag color={override.expired ? "default" : "green"}>
            {override.expired ? "On (expired)" : "On"}
          </Tag>
        ) : (
          <Tag color={override.expired ? "default" : "red"}>
            {override.expired ? "Off (expired)" : "Off"}
          </Tag>
        )}
        {override.enabled && limitText(definition, override.limit_value)}{" "}
        <Text type="secondary">{until}</Text>
      </span>
      {override.reason && <Text type="secondary">{override.reason}</Text>}
      {override.granted_by && (
        <Text type="secondary" style={{ fontSize: 12 }}>
          By {override.granted_by.name}
        </Text>
      )}
    </Space>
  );
}

/** A shop's effective features: its plan against its overrides, with add, edit and remove for super-admins. */
export default function FeaturesDrawer({ consumer, canEdit, onClose }: Props) {
  const { messageApi } = useMessageStore();
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState<FeatureRow | null>(null);
  const consumerId = consumer?.id ?? 0;
  const queryKey = [endpoints.consumerFeatureOverrides(consumerId)];

  const { data, isLoading, isError } = useQuery<ConsumerFeaturesResponse>({
    queryKey,
    queryFn: () => get(endpoints.consumerFeatureOverrides(consumerId)),
    enabled: !!consumer,
  });

  const remove = useMutation({
    mutationFn: async (key: string) =>
      await deleteApi(endpoints.consumerFeatureOverride(consumerId, key)),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey });
      messageApi?.success("Override removed");
    },
    onError: (error) => {
      messageApi?.error(getErrorMessage(error, "Something went wrong"));
    },
  });

  const rows = data ? buildFeatureRows(data) : [];
  const groups = [...new Set(rows.map((row) => row.definition.group))];

  return (
    <Drawer
      open={!!consumer}
      onClose={onClose}
      destroyOnHidden
      width="min(760px, 100vw)"
      title={`Features: ${consumer?.company_name ?? ""}`}
    >
      {isLoading && <Spin />}
      {isError && <Alert type="error" message="Failed to load features" />}
      {data && (
        <Space direction="vertical" size={16} style={{ width: "100%" }}>
          <Text>
            Plan: <Tag>{data.plan.name}</Tag> An override replaces the plan for
            this shop only: a trial, an add-on, or taking a feature away.
          </Text>
          {groups.map((group) => (
            <div key={group} data-testid={`feature-group-${group}`}>
              <Text strong>{group}</Text>
              {rows
                .filter((row) => row.definition.group === group)
                .map((row) => (
                  <div
                    key={row.definition.key}
                    data-testid={`feature-${row.definition.key}`}
                    style={{
                      border: "1px solid #f0f0f0",
                      borderRadius: 8,
                      padding: 12,
                      marginTop: 8,
                    }}
                  >
                    <Space
                      style={{ width: "100%", justifyContent: "space-between" }}
                      align="start"
                      wrap
                    >
                      <div>
                        <Text strong>{row.definition.label}</Text>
                        <br />
                        <Text type="secondary">
                          {row.definition.description}
                        </Text>
                      </div>
                      <Tag color={row.effective.on ? "green" : "default"}>
                        {row.effective.on ? "On now" : "Off now"}
                        {row.effective.on &&
                          limitText(row.definition, row.effective.limit) &&
                          `, ${limitText(row.definition, row.effective.limit)}`}
                        {row.effective.source === "override" &&
                          " (from override)"}
                      </Tag>
                    </Space>
                    <div style={{ marginTop: 8 }}>
                      <Text type="secondary">Plan: </Text>
                      {row.plan.included ? (
                        <span>
                          Included
                          {limitText(row.definition, row.plan.limit) &&
                            `, ${limitText(row.definition, row.plan.limit)}`}
                        </span>
                      ) : (
                        <span>Not included</span>
                      )}
                    </div>
                    <div>
                      <Text type="secondary">Override: </Text>
                      <OverrideText row={row} />
                    </div>
                    {canEdit && (
                      <Space style={{ marginTop: 8 }}>
                        <Button size="small" onClick={() => setEditing(row)}>
                          {row.override ? "Edit override" : "Add override"}
                        </Button>
                        {row.override && (
                          <Popconfirm
                            title="Remove this override?"
                            description="The shop goes back to what its plan says."
                            okText="Remove"
                            onConfirm={() => remove.mutate(row.definition.key)}
                          >
                            <Button size="small" danger>
                              Remove override
                            </Button>
                          </Popconfirm>
                        )}
                      </Space>
                    )}
                  </div>
                ))}
            </div>
          ))}
        </Space>
      )}
      <FeatureOverrideModal
        consumerId={consumerId}
        row={editing}
        onClose={() => setEditing(null)}
      />
    </Drawer>
  );
}
