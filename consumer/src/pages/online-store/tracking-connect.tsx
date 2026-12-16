import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Alert,
  Button,
  Card,
  Input,
  Popconfirm,
  Space,
  Spin,
  Switch,
  Table,
  Tag,
  Typography,
} from "antd";
import { useEffect, useState, type ReactNode } from "react";
import { storeApi } from "../../api/store-api";
import { Permissions } from "../../constants/permissions";
import { queryKeys, queryStaleTimeMap } from "../../constants/queryKeys";
import { useAuthStore } from "../../stores/authStore";
import { useMessageStore } from "../../stores/messageStore";
import type {
  StoreTracking,
  StoreTrackingChange,
  TrackingEvent,
} from "../../types/store.types";
import { getErrorMessage } from "../../utils/api-error";
import { formatCurrency } from "../../utils/formatters";

const STATUS: Record<TrackingEvent["status"], { color: string; text: string }> =
  {
    WAITING: { color: "default", text: "Waiting for payment" },
    PENDING: { color: "blue", text: "Sending" },
    SENT: { color: "green", text: "Sent" },
    SKIPPED: { color: "default", text: "Not sent" },
    FAILED: { color: "red", text: "Failed" },
  };

const Field = ({ label, children }: { label: string; children: ReactNode }) => (
  <label className="block" style={{ maxWidth: 560 }}>
    <span className="mb-1 block font-medium">{label}</span>
    {children}
  </label>
);

/** The shop's own Meta Pixel, Conversions API token and Google Analytics ID (PLAN 27.6). The token is write-only. */
export default function TrackingConnectTab() {
  const queryClient = useQueryClient();
  const { messageApi } = useMessageStore();
  const permissions = useAuthStore((s) => s.user?.permissions ?? []);
  const canEdit =
    permissions.includes(Permissions.online_store_marketing) &&
    permissions.includes(Permissions.online_store_secrets);
  const query = useQuery({
    queryKey: [queryKeys.storeTracking],
    queryFn: storeApi.tracking,
    staleTime: queryStaleTimeMap[queryKeys.storeTracking],
  });
  const data = query.data;
  const [pixel, setPixel] = useState("");
  const [token, setToken] = useState("");
  const [testCode, setTestCode] = useState("");
  const [ga4, setGa4] = useState("");
  useEffect(() => {
    setPixel(data?.meta_pixel_id ?? "");
    setTestCode(data?.meta_test_event_code ?? "");
  }, [data?.meta_pixel_id, data?.meta_test_event_code]);
  useEffect(() => {
    setGa4(data?.ga4_measurement_id ?? "");
  }, [data?.ga4_measurement_id]);

  const save = useMutation({
    mutationFn: (change: StoreTrackingChange) =>
      storeApi.updateTracking(change),
    // The token must not linger in the mutation cache once it has been sent
    gcTime: 0,
    onSuccess: (saved: StoreTracking) => {
      queryClient.setQueryData([queryKeys.storeTracking], saved);
      setToken("");
      messageApi?.success("Saved.");
    },
    onError: (error) =>
      messageApi?.error(
        getErrorMessage(error, "The change could not be saved."),
      ),
  });

  if (query.isError) {
    return (
      <Alert
        type="error"
        message={getErrorMessage(
          query.error,
          "The settings could not be loaded.",
        )}
      />
    );
  }
  if (!data) return <Spin aria-label="Loading settings" />;

  const toggle = (
    name: "meta_enabled" | "ga4_enabled",
    label: string,
    on: boolean,
    typed: string,
    idField: "meta_pixel_id" | "ga4_measurement_id",
  ) => (
    <Space>
      <Switch
        aria-label={label}
        disabled={!canEdit}
        loading={save.isPending}
        checked={on}
        // Turning on takes the ID typed in the box with it
        onChange={(checked) =>
          save.mutate({
            [name]: checked,
            ...(checked && typed.trim() ? { [idField]: typed.trim() } : {}),
          })
        }
      />
      <strong>{on ? "On" : "Off"}</strong>
    </Space>
  );

  return (
    <Space direction="vertical" size="middle" style={{ width: "100%" }}>
      {!canEdit ? (
        <Alert
          type="info"
          showIcon
          message="Only someone with the Gateway keys permission can change these settings."
        />
      ) : null}
      <Alert
        type="info"
        showIcon
        message="Visitors are asked first. The Meta Pixel and Google Analytics load, and purchases are reported, only for visitors who press Accept on your website. Nothing is tracked in your preview."
      />
      <Card
        title="Meta (Facebook) Pixel"
        extra={toggle(
          "meta_enabled",
          "Meta Pixel on or off",
          data.meta_enabled,
          pixel,
          "meta_pixel_id",
        )}
      >
        <Space direction="vertical" size="middle" style={{ width: "100%" }}>
          <Field label="Pixel ID">
            <Input
              aria-label="Pixel ID"
              inputMode="numeric"
              maxLength={20}
              disabled={!canEdit}
              value={pixel}
              onChange={(e) => setPixel(e.target.value)}
              placeholder="From Meta Events Manager"
            />
          </Field>
          <Field label="Conversions API access token (optional)">
            <Input.Password
              aria-label="Conversions API access token"
              autoComplete="new-password"
              maxLength={512}
              disabled={!canEdit || !data.encryption_ready}
              visibilityToggle={false}
              value={token}
              onChange={(e) => setToken(e.target.value)}
              placeholder={
                data.capi_token_set
                  ? (data.capi_token_hint ?? "Saved")
                  : "Paste the token"
              }
            />
            <span className="mt-1 block text-gray-600">
              With a token, purchases are also sent from our server, so they are
              counted even when the browser blocks the Pixel. The token is
              stored encrypted and never shown again. Leave the box empty to
              keep the saved one.
            </span>
          </Field>
          {!data.encryption_ready ? (
            <Alert
              type="warning"
              showIcon
              message="Access tokens cannot be saved on this server yet. Please contact PosBuzz support."
            />
          ) : null}
          <Field label="Test event code (optional)">
            <Input
              aria-label="Test event code"
              maxLength={40}
              disabled={!canEdit}
              value={testCode}
              onChange={(e) => setTestCode(e.target.value)}
              placeholder="TEST12345"
            />
            <span className="mt-1 block text-gray-600">
              Only while testing in Events Manager. Remove it afterwards.
            </span>
          </Field>
          <Space wrap>
            <Button
              type="primary"
              disabled={!canEdit}
              loading={save.isPending}
              onClick={() =>
                save.mutate({
                  meta_pixel_id: pixel.trim() || null,
                  meta_test_event_code: testCode.trim() || null,
                  ...(token.trim() ? { capi_token: token.trim() } : {}),
                  ...(pixel.trim() ? {} : { meta_enabled: false }),
                })
              }
            >
              Save Meta settings
            </Button>
            {data.capi_token_set && canEdit ? (
              <Popconfirm
                title="Remove the saved access token?"
                okText="Remove"
                onConfirm={() => save.mutate({ remove_capi_token: true })}
              >
                <Button danger>Remove token</Button>
              </Popconfirm>
            ) : null}
          </Space>
        </Space>
      </Card>
      <Card
        title="Google Analytics (GA4)"
        extra={toggle(
          "ga4_enabled",
          "Google Analytics on or off",
          data.ga4_enabled,
          ga4,
          "ga4_measurement_id",
        )}
      >
        <Space direction="vertical" size="middle" style={{ width: "100%" }}>
          <Field label="Measurement ID">
            <Input
              aria-label="Measurement ID"
              maxLength={22}
              disabled={!canEdit}
              value={ga4}
              onChange={(e) => setGa4(e.target.value)}
              placeholder="G-XXXXXXXXXX"
            />
          </Field>
          <Button
            type="primary"
            disabled={!canEdit}
            loading={save.isPending}
            onClick={() =>
              save.mutate({
                ga4_measurement_id: ga4.trim() || null,
                ...(ga4.trim() ? {} : { ga4_enabled: false }),
              })
            }
          >
            Save Google settings
          </Button>
        </Space>
      </Card>
      <Card title="Purchases sent from our server">
        <Table
          size="small"
          rowKey="id"
          pagination={false}
          scroll={{ x: "max-content" }}
          dataSource={data.recent_events}
          locale={{
            emptyText: (
              <Typography.Text type="secondary">
                Nothing yet. A purchase appears here when a visitor who accepted
                tracking places an order and a token is saved.
              </Typography.Text>
            ),
          }}
          columns={[
            { title: "Order", dataIndex: "order_number" },
            {
              title: "Value",
              dataIndex: "value",
              align: "right",
              render: (value: string) => formatCurrency(value),
            },
            {
              title: "Status",
              dataIndex: "status",
              render: (value: TrackingEvent["status"]) => (
                <Tag color={STATUS[value].color}>{STATUS[value].text}</Tag>
              ),
            },
            {
              title: "Note",
              dataIndex: "reason",
              render: (value: string | null) => value ?? "",
            },
            {
              title: "When",
              dataIndex: "created_at",
              render: (value: string) => new Date(value).toLocaleString(),
            },
          ]}
        />
      </Card>
    </Space>
  );
}
