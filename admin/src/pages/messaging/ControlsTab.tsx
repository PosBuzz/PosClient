import { useQuery } from "@tanstack/react-query";
import {
  Alert,
  Button,
  Card,
  Descriptions,
  Input,
  Space,
  Switch,
  Tag,
} from "antd";
import { useEffect, useState } from "react";
import { endpoints } from "../../api/endpoints";
import { get, patch, post } from "../../api/http";
import { useMessageStore } from "../../stores/messageStore";
import ShopSelect from "./ShopSelect";
import { useAction } from "./useAction";
import { clockToMinutes, formatTaka, minutesToClock } from "./money";
import type {
  DeliveryRun,
  LedgerMismatch,
  MasterSnapshot,
  PlatformControls,
  ProviderBalance,
  SendingWindow,
  ShopControl,
} from "./types";

const CONTROLS = "messaging-controls";

function Platform() {
  const [reason, setReason] = useState("");
  const controls = useQuery<PlatformControls>({
    queryKey: [CONTROLS],
    queryFn: () => get(endpoints.messagingControls),
  });
  const save = useAction(
    (b: {
      promotional_paused?: boolean;
      transactional_paused?: boolean;
      reason?: string;
    }) => patch(endpoints.messagingControls, b),
    "Saved.",
    [CONTROLS],
  );
  const c = controls.data;
  return (
    <Card title="Pause sending for the whole platform" className="mb-4!">
      {c && (c.promotionalPaused || c.transactionalPaused) ? (
        <Alert
          className="mb-3!"
          type="warning"
          showIcon
          message={`Paused${c.reason ? `: ${c.reason}` : ""}`}
        />
      ) : null}
      <Space direction="vertical">
        <span>
          <Switch
            aria-label="Pause all promotional SMS"
            checked={c?.promotionalPaused ?? false}
            onChange={(v) =>
              save.mutate({
                promotional_paused: v,
                reason: reason.trim() || undefined,
              })
            }
          />{" "}
          Pause all promotional SMS (campaign pause)
        </span>
        <span>
          <Switch
            aria-label="Pause all transactional SMS"
            checked={c?.transactionalPaused ?? false}
            onChange={(v) =>
              save.mutate({
                transactional_paused: v,
                reason: reason.trim() || undefined,
              })
            }
          />{" "}
          Pause all transactional SMS (also stops promotional)
        </span>
        <Input
          aria-label="Reason for the pause"
          placeholder="Reason, shown to shops"
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
      </Space>
    </Card>
  );
}

function ShopPause() {
  const [shopId, setShopId] = useState<number | undefined>();
  const [reason, setReason] = useState("");
  const control = useQuery<ShopControl>({
    queryKey: [CONTROLS, "shop", shopId],
    queryFn: () => get(endpoints.messagingShopControl(shopId!)),
    enabled: shopId !== undefined,
  });
  const save = useAction(
    (paused: boolean) =>
      patch(endpoints.messagingShopControl(shopId!), {
        paused,
        reason: reason.trim() || undefined,
      }),
    "Saved.",
    [CONTROLS],
  );
  return (
    <Card title="Pause one shop" className="mb-4!">
      <Space direction="vertical">
        <ShopSelect value={shopId} onChange={setShopId} />
        {shopId !== undefined ? (
          <>
            <span>
              <Switch
                aria-label="Pause this shop"
                checked={control.data?.paused ?? false}
                onChange={(v) => save.mutate(v)}
              />{" "}
              {control.data?.paused ? (
                <Tag color="red">paused</Tag>
              ) : (
                "Sending allowed"
              )}
            </span>
            <Input
              aria-label="Reason for pausing the shop"
              placeholder="Reason"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          </>
        ) : null}
      </Space>
    </Card>
  );
}

function Window() {
  const { messageApi } = useMessageStore();
  const win = useQuery<SendingWindow>({
    queryKey: [CONTROLS, "window"],
    queryFn: () => get(endpoints.messagingWindow),
  });
  const [start, setStart] = useState("09:00");
  const [end, setEnd] = useState("20:00");
  useEffect(() => {
    if (win.data) {
      setStart(minutesToClock(win.data.startMinute));
      setEnd(minutesToClock(win.data.endMinute));
    }
  }, [win.data]);
  const save = useAction(
    (b: { enabled?: boolean; start_minute?: number; end_minute?: number }) =>
      patch(endpoints.messagingWindow, b),
    "Sending window saved.",
    [CONTROLS],
  );
  return (
    <Card title="Platform sending window" className="mb-4!">
      <p>
        Off by default. Turn it on only if the operator or BTRC enforce sending
        hours.
      </p>
      <Space wrap>
        <Switch
          aria-label="Use a sending window"
          checked={win.data?.enabled ?? false}
          onChange={(enabled) => save.mutate({ enabled })}
        />
        <Input
          aria-label="Window starts (HH:MM)"
          style={{ width: 90 }}
          value={start}
          onChange={(e) => setStart(e.target.value)}
        />
        <Input
          aria-label="Window ends (HH:MM)"
          style={{ width: 90 }}
          value={end}
          onChange={(e) => setEnd(e.target.value)}
        />
        <Button
          onClick={() => {
            const s = clockToMinutes(start);
            const e = clockToMinutes(end, 1440);
            if (s === null || e === null || e <= s) {
              messageApi?.error(
                "Use times like 09:00, and an end after the start.",
              );
              return;
            }
            save.mutate({ start_minute: s, end_minute: e });
          }}
        >
          Save times
        </Button>
      </Space>
    </Card>
  );
}

function Master() {
  const provider = useQuery<ProviderBalance>({
    queryKey: [CONTROLS, "provider"],
    queryFn: () => get(endpoints.messagingProviderBalance),
  });
  const monitor = useQuery<{ snapshot: MasterSnapshot | null }>({
    queryKey: [CONTROLS, "monitor"],
    queryFn: () => get(endpoints.messagingMasterMonitor),
  });
  const run = useAction(
    () => post(endpoints.messagingMasterMonitorRun, {}),
    "Checked.",
    [CONTROLS],
  );
  const verify = useAction(
    () => post(endpoints.messagingLedgerVerify, {}),
    (r: unknown) => {
      const rows = (
        Array.isArray(r)
          ? r
          : ((r as { mismatches?: LedgerMismatch[] })?.mismatches ?? [])
      ) as LedgerMismatch[];
      return rows.length
        ? `${rows.length} shop balance(s) do not match the ledger.`
        : "Every shop balance matches its ledger.";
    },
    [],
  );
  const delivery = useAction(
    () => post(endpoints.messagingDeliveryRun, {}),
    (r: DeliveryRun) =>
      `Delivery round: ${r.polled} checked, ${r.delivered} delivered, ${r.undelivered} not delivered.`,
    [],
  );
  const snap = monitor.data?.snapshot;
  return (
    <Card title="Operator balance and monitor">
      <Descriptions column={1} size="small" className="mb-3">
        <Descriptions.Item label="Held at the operator">
          {provider.data?.configured
            ? formatTaka(provider.data.balance?.balancePoisha ?? 0)
            : "No provider set up"}
        </Descriptions.Item>
        <Descriptions.Item label="Expires">
          {provider.data?.balance?.expiresAt
            ? new Date(provider.data.balance.expiresAt).toLocaleDateString()
            : "-"}
        </Descriptions.Item>
        <Descriptions.Item label="Held by all shops">
          {snap ? formatTaka(snap.shops_total_poisha) : "-"}
        </Descriptions.Item>
        <Descriptions.Item label="Last check">
          {snap
            ? new Date(snap.checked_at).toLocaleString()
            : "Not checked yet"}
        </Descriptions.Item>
      </Descriptions>
      {snap?.alerts.length ? (
        <Alert
          type="error"
          showIcon
          className="mb-3!"
          message="Monitor alerts"
          description={
            <ul className="m-0 pl-4">
              {snap.alerts.map((a) => (
                <li key={a}>{a}</li>
              ))}
            </ul>
          }
        />
      ) : null}
      <Space wrap>
        <Button loading={run.isPending} onClick={() => run.mutate(undefined)}>
          Check the balance now
        </Button>
        <Button
          loading={verify.isPending}
          onClick={() => verify.mutate(undefined)}
        >
          Check every shop ledger
        </Button>
        <Button
          loading={delivery.isPending}
          onClick={() => delivery.mutate(undefined)}
        >
          Run a delivery-report round
        </Button>
      </Space>
    </Card>
  );
}

/** Kill switches (platform, per shop), the sending window, and the master balance with its alerts */
export default function ControlsTab() {
  return (
    <>
      <Platform />
      <ShopPause />
      <Window />
      <Master />
    </>
  );
}
