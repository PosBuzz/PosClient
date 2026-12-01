import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Alert,
  Button,
  Card,
  Descriptions,
  Input,
  List,
  Radio,
  Space,
  Switch,
  Tag,
  Typography,
} from "antd";
import { useState } from "react";
import { storeApi } from "../../api/store-api";
import PageTitle from "../../components/PageTitle";
import { Permissions } from "../../constants/permissions";
import { queryKeys, queryStaleTimeMap } from "../../constants/queryKeys";
import { useAuthStore } from "../../stores/authStore";
import { useMessageStore } from "../../stores/messageStore";
import type {
  ManualPaymentMethod,
  PaymentGatewayCard,
  PaymentMode,
  PaymentsOverview,
} from "../../types/store.types";
import { getErrorMessage } from "../../utils/api-error";
import { setPageTitle } from "../../utils/setPageTitle";

const STATUS = {
  NOT_SET_UP: { color: "default", text: "Not set up" },
  TESTING: { color: "blue", text: "Testing" },
  ON: { color: "green", text: "On" },
  NEEDS_ATTENTION: { color: "red", text: "Needs attention" },
} as const;

/** Online Store → Payments: gateways with their own keys, manual bKash / Nagad, and PosBuzz support access (PLAN 13.4). */
export default function OnlineStorePayments() {
  const queryClient = useQueryClient();
  const { messageApi } = useMessageStore();
  const permissions = useAuthStore((s) => s.user?.permissions ?? []);
  const canManage = permissions.includes(Permissions.online_store_payments);
  const canKeys =
    canManage && permissions.includes(Permissions.online_store_secrets);
  const query = useQuery({
    queryKey: [queryKeys.storePayments],
    queryFn: storeApi.payments,
    staleTime: queryStaleTimeMap[queryKeys.storePayments],
  });
  const data = query.data;
  const settled = (next: PaymentsOverview, text?: string) => {
    queryClient.setQueryData([queryKeys.storePayments], next);
    if (text) messageApi?.success(text);
  };
  const fail = (error: unknown) =>
    messageApi?.error(getErrorMessage(error, "The change could not be saved."));

  const support = useMutation({
    mutationFn: (on: boolean) =>
      on ? storeApi.allowSupport(24) : storeApi.stopSupport(),
    onSuccess: (next) => settled(next, "Support access updated."),
    onError: fail,
  });

  return (
    <>
      {setPageTitle("Online Store payments")}
      <PageTitle
        title="Payments"
        breadcrumbs={[
          { title: "Dashboard", href: "/" },
          { title: "Online Store" },
          { title: "Payments" },
        ]}
      />
      {query.isError ? (
        <Alert
          type="error"
          className="mb-4!"
          message={getErrorMessage(
            query.error,
            "The payment settings could not be loaded.",
          )}
        />
      ) : null}
      {data ? (
        <Space direction="vertical" size="middle" style={{ width: "100%" }}>
          {!data.encryption_ready ? (
            <Alert
              type="warning"
              showIcon
              message="Gateway keys cannot be saved on this server yet. Please contact PosBuzz support."
            />
          ) : null}
          {!data.plan.gateways_allowed ? (
            <Alert
              type="info"
              showIcon
              message="Your plan does not include online payment gateways. You can still take bKash and Nagad send-money payments."
            />
          ) : null}
          {data.gateways.map((g) => (
            <GatewayCardView
              key={g.gateway}
              card={g}
              canManage={canManage}
              canKeys={canKeys}
              settled={settled}
              fail={fail}
              messageApi={messageApi}
            />
          ))}
          {data.manual.map((m) => (
            <ManualCard
              key={m.method}
              method={m}
              canManage={canManage}
              settled={settled}
              fail={fail}
            />
          ))}
          <Card title="Help from PosBuzz support">
            <Typography.Paragraph>
              Let PosBuzz support enter your gateway keys, test them and turn
              them on for you. Support can never read your saved keys, and every
              action appears below.
            </Typography.Paragraph>
            {data.support_session ? (
              <Space>
                <Tag color="green">
                  Allowed until{" "}
                  {new Date(data.support_session.expires_at).toLocaleString()}
                </Tag>
                {canKeys ? (
                  <Button
                    onClick={() => support.mutate(false)}
                    loading={support.isPending}
                  >
                    Stop support access
                  </Button>
                ) : null}
              </Space>
            ) : canKeys ? (
              <Button
                onClick={() => support.mutate(true)}
                loading={support.isPending}
              >
                Allow PosBuzz support for 24 hours
              </Button>
            ) : (
              <Typography.Text type="secondary">Not allowed.</Typography.Text>
            )}
          </Card>
          <Card title="Recent payment activity">
            <List
              size="small"
              locale={{ emptyText: "Nothing yet." }}
              dataSource={data.activity}
              renderItem={(a) => (
                <List.Item>
                  {new Date(a.at).toLocaleString()}: {a.action.replace("payment.", "").replace(/_/g, " ")}
                  {a.target ? ` (${a.target})` : ""} by {a.by}
                </List.Item>
              )}
            />
          </Card>
        </Space>
      ) : null}
    </>
  );
}

interface Shared {
  settled: (next: PaymentsOverview, text?: string) => void;
  fail: (error: unknown) => void;
}

function GatewayCardView({
  card,
  canManage,
  canKeys,
  settled,
  fail,
  messageApi,
}: Shared & {
  card: PaymentGatewayCard;
  canManage: boolean;
  canKeys: boolean;
  messageApi: ReturnType<typeof useMessageStore.getState>["messageApi"];
}) {
  // Secrets are write-only: the inputs start empty and a blank one keeps what is saved
  const [values, setValues] = useState<Record<string, string>>({});
  const [name, setName] = useState(card.display_name ?? "");
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(
    null,
  );
  const change = useMutation({
    mutationFn: (c: Parameters<typeof storeApi.updateGateway>[1]) =>
      storeApi.updateGateway(card.gateway, c),
    onSuccess: (next) => {
      settled(next, "Saved.");
      setResult(null);
    },
    onError: fail,
  });
  const save = useMutation({
    mutationFn: () =>
      storeApi.saveCredentials(card.gateway, card.mode, values),
    onSuccess: (next) => {
      settled(next, "Keys saved. Test the connection before turning it on.");
      setValues({});
      setResult(null);
    },
    onError: fail,
  });
  const test = useMutation({
    mutationFn: () => storeApi.testGateway(card.gateway),
    onSuccess: (r) => {
      setResult(r);
      void storeApi.payments().then((next) => settled(next));
    },
    onError: fail,
  });
  const rotate = useMutation({
    mutationFn: () => storeApi.rotateWebhook(card.gateway),
    onSuccess: (next) => settled(next, "The old address no longer works."),
    onError: fail,
  });
  const filled = Object.values(values).some((v) => v.trim());
  const modeName = card.mode === "LIVE" ? "Live" : "Sandbox";

  return (
    <Card
      title={
        // One wrapping row, not title + extra: on a phone the extra controls squeezed the status tag out of sight
        <div className="flex flex-wrap items-center justify-between gap-2 py-3">
          <Space>
            {card.label}
            <Tag color={STATUS[card.status].color}>{STATUS[card.status].text}</Tag>
          </Space>
          <Space>
            <Radio.Group
              value={card.mode}
              disabled={!canManage}
              onChange={(e) =>
                change.mutate({ mode: e.target.value as PaymentMode })
              }
              optionType="button"
              options={[
                { label: "Sandbox", value: "SANDBOX" },
                { label: "Live", value: "LIVE" },
              ]}
            />
            <Switch
              checked={card.enabled}
              disabled={!canManage}
              loading={change.isPending}
              checkedChildren="On"
              unCheckedChildren="Off"
              aria-label={`${card.label} on or off`}
              onChange={(enabled) => change.mutate({ enabled })}
            />
          </Space>
        </div>
      }
    >
      <Space direction="vertical" style={{ width: "100%" }}>
        {card.mode === "SANDBOX" ? (
          <Alert
            type="info"
            showIcon
            message="Sandbox is for testing: no real money moves. Customers see these payments marked as test payments."
          />
        ) : null}
        <Typography.Text strong>{modeName} keys</Typography.Text>
        {card.fields.map((f) => (
          <div key={f.name}>
            <label>
              {f.label}
              <Input
                type={f.kind === "text" ? "text" : "password"}
                autoComplete="off"
                disabled={!canKeys}
                value={values[f.name] ?? ""}
                placeholder={f.hint ?? "Not saved"}
                onChange={(e) =>
                  setValues((v) => ({ ...v, [f.name]: e.target.value }))
                }
              />
            </label>
            {f.help ? (
              <Typography.Text type="secondary">{f.help}</Typography.Text>
            ) : null}
          </div>
        ))}
        <Space wrap>
          {canKeys ? (
            <Button
              type="primary"
              disabled={!filled}
              loading={save.isPending}
              onClick={() => save.mutate()}
            >
              Save keys
            </Button>
          ) : (
            <Typography.Text type="secondary">
              Saving keys needs the Gateway keys permission.
            </Typography.Text>
          )}
          <Button
            disabled={!canManage || !card.credentials_saved[card.mode]}
            loading={test.isPending}
            onClick={() => test.mutate()}
          >
            Test connection
          </Button>
        </Space>
        {result ? (
          <Alert
            type={result.ok ? "success" : "error"}
            showIcon
            message={result.message}
          />
        ) : card.last_test_at ? (
          <Typography.Text type="secondary">
            Last test: {card.last_test_ok ? "connected" : "failed"} in{" "}
            {card.last_test_mode === "LIVE" ? "Live" : "Sandbox"} mode,{" "}
            {new Date(card.last_test_at).toLocaleString()}.
          </Typography.Text>
        ) : null}
        <Space.Compact style={{ width: "100%" }}>
          <Input
            placeholder={`${card.label} (name shown at checkout)`}
            value={name}
            maxLength={60}
            disabled={!canManage}
            onChange={(e) => setName(e.target.value)}
          />
          <Button
            disabled={!canManage || name === (card.display_name ?? "")}
            onClick={() => change.mutate({ display_name: name })}
          >
            Save name
          </Button>
        </Space.Compact>
        {card.webhook.setup === "none" ? (
          <Typography.Text type="secondary">
            {card.label} payments need no notification address: an order is
            marked paid when the customer returns to your website, or within
            about ten minutes if they close the page first.
          </Typography.Text>
        ) : null}
        {card.webhook.url ? (
          <Descriptions size="small" column={1} bordered>
            <Descriptions.Item label="What to give your gateway">
              <Typography.Paragraph copyable={{ text: card.webhook.url }} style={{ marginBottom: 0 }}>
                Notification (IPN) address: {card.webhook.url}
              </Typography.Paragraph>
              <Typography.Text type="secondary">
                Optional. Ask {card.label} support to send payment notices to
                this address. Orders are paid without it.
              </Typography.Text>
              {canKeys ? (
                <div>
                  <Button
                    size="small"
                    loading={rotate.isPending}
                    onClick={() => {
                      rotate.mutate();
                      messageApi?.info("Making a new address…");
                    }}
                  >
                    Make a new address
                  </Button>
                </div>
              ) : null}
            </Descriptions.Item>
          </Descriptions>
        ) : null}
      </Space>
    </Card>
  );
}

function ManualCard({
  method,
  canManage,
  settled,
  fail,
}: Shared & { method: ManualPaymentMethod; canManage: boolean }) {
  const kind = method.method === "MANUAL_BKASH" ? "bkash" : "nagad";
  const label = kind === "bkash" ? "bKash" : "Nagad";
  const [number, setNumber] = useState(method.account_number ?? "");
  const [text, setText] = useState(method.instructions ?? "");
  const save = useMutation({
    mutationFn: (c: Parameters<typeof storeApi.updateManual>[1]) =>
      storeApi.updateManual(kind, c),
    onSuccess: (next) => settled(next, "Saved."),
    onError: fail,
  });
  return (
    <Card
      title={`${label} send money`}
      extra={
        <Switch
          checked={method.enabled}
          disabled={!canManage}
          checkedChildren="On"
          unCheckedChildren="Off"
          aria-label={`${label} send money on or off`}
          onChange={(enabled) =>
            save.mutate({ enabled, account_number: number || null })
          }
        />
      }
    >
      <Space direction="vertical" style={{ width: "100%" }}>
        <Typography.Text type="secondary">
          The customer sends money to your number and enters the transaction ID.
          You check it in your {label} account and press Verify payment on the
          order.
        </Typography.Text>
        <label>
          Your {label} number
          <Input
            value={number}
            disabled={!canManage}
            maxLength={14}
            placeholder="01XXXXXXXXX"
            onChange={(e) => setNumber(e.target.value)}
          />
        </label>
        <label>
          Note for customers
          <Input.TextArea
            value={text}
            disabled={!canManage}
            maxLength={500}
            rows={2}
            onChange={(e) => setText(e.target.value)}
          />
        </label>
        <Button
          disabled={!canManage}
          loading={save.isPending}
          onClick={() =>
            save.mutate({ account_number: number || null, instructions: text })
          }
        >
          Save
        </Button>
      </Space>
    </Card>
  );
}
