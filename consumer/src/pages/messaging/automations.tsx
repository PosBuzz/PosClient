import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Button,
  Card,
  Form,
  Input,
  InputNumber,
  Modal,
  Popconfirm,
  Radio,
  Select,
  Space,
  Switch,
  Table,
  Tag,
} from "antd";
import { useState } from "react";
import { campaignsApi } from "../../api/campaigns-api";
import { promotionApi } from "../../api/promotion-api";
import MessageBodyField from "../../components/messaging/MessageBodyField";
import PageTitle from "../../components/PageTitle";
import { Permissions } from "../../constants/permissions";
import { queryKeys, queryStaleTimeMap } from "../../constants/queryKeys";
import { useCan } from "../../hooks/useCan";
import { usePlanFeatures } from "../../hooks/usePlanFeatures";
import { PlanFeatures } from "../../constants/planFeatures";
import { useMessageStore } from "../../stores/messageStore";
import type {
  Automation,
  AutomationInput,
  AutomationTrigger,
  MessageReport,
} from "../../types/campaigns.types";
import { getErrorMessage } from "../../utils/api-error";
import { setPageTitle } from "../../utils/setPageTitle";
import { formatPoisha } from "../../utils/sms-money";

export const TRIGGERS: {
  value: AutomationTrigger;
  label: string;
  transactional: boolean;
}[] = [
  { value: "AFTER_SALE", label: "After a sale", transactional: false },
  {
    value: "DAYS_SINCE_LAST_PURCHASE",
    label: "Days since the last purchase (win-back)",
    transactional: false,
  },
  {
    value: "DAYS_AFTER_FIRST_PURCHASE",
    label: "Days after the first purchase (welcome)",
    transactional: false,
  },
  { value: "BIRTHDAY", label: "Birthday", transactional: false },
  {
    value: "POINTS_REACHED",
    label: "Reward points reach a number",
    transactional: false,
  },
  {
    value: "DUE_REMINDER",
    label: "Reminder for an unpaid balance",
    transactional: true,
  },
  {
    value: "ORDER_STATUS",
    label: "Online order status changes",
    transactional: true,
  },
];
const STATUSES = [
  { value: "CONFIRMED", label: "Confirmed" },
  { value: "OUT_FOR_DELIVERY", label: "Out for delivery" },
  { value: "DELIVERED", label: "Delivered" },
];

const BLANK: AutomationInput = {
  name: "",
  trigger: "AFTER_SALE",
  params: {},
  delay_minutes: 0,
  window_start: null,
  window_end: null,
  body: "",
  channel: "SMS",
  subject: null,
  segment_id: null,
  sender_id: null,
  promotion_id: null,
  unique_codes: false,
  offer_url: null,
  opt_out_link: false,
};

const DELAY_UNITS = [
  { value: 1, label: "minutes" },
  { value: 60, label: "hours" },
  { value: 1440, label: "days" },
];

/** What a trigger needs besides the message */
function TriggerParams({
  value,
  onChange,
}: {
  value: AutomationInput;
  onChange: (change: Partial<AutomationInput>) => void;
}) {
  const set = (params: Automation["params"]) =>
    onChange({ params: { ...value.params, ...params } });
  switch (value.trigger) {
    case "DAYS_SINCE_LAST_PURCHASE":
    case "DAYS_AFTER_FIRST_PURCHASE":
    case "DUE_REMINDER":
      return (
        <Form.Item label="Number of days">
          <InputNumber
            aria-label="Number of days"
            min={1}
            max={730}
            value={value.params.days ?? null}
            onChange={(v) => set({ days: v ?? undefined })}
          />
        </Form.Item>
      );
    case "BIRTHDAY":
      return (
        <Form.Item label="Days before the birthday (0 = on the day)">
          <InputNumber
            aria-label="Days before the birthday"
            min={0}
            max={30}
            value={value.params.before_days ?? 0}
            onChange={(v) => set({ before_days: v ?? 0 })}
          />
        </Form.Item>
      );
    case "POINTS_REACHED":
      return (
        <Form.Item label="Points">
          <InputNumber
            aria-label="Points"
            min={1}
            value={value.params.points ?? null}
            onChange={(v) => set({ points: v ?? undefined })}
          />
        </Form.Item>
      );
    case "ORDER_STATUS":
      return (
        <Form.Item label="When the order becomes">
          <Select
            aria-label="Order status"
            value={value.params.to_status}
            onChange={(v) => set({ to_status: v })}
            options={STATUSES}
          />
        </Form.Item>
      );
    default:
      return null;
  }
}

/** Messaging → Automations: a message that goes out when something happens to a customer. */
export default function Automations() {
  const queryClient = useQueryClient();
  const { messageApi } = useMessageStore();
  const canCreate = useCan(Permissions.campaigns_create);
  const canSendSms = useCan(Permissions.campaigns_send);
  const canSendEmail = useCan(Permissions.campaigns_send_email);
  const { hasFeature } = usePlanFeatures();
  const emailPlan = hasFeature(PlanFeatures.messagingEmail);
  const smsPlan = hasFeature(PlanFeatures.messagingSms);
  // Switching an automation on or off needs the permission of its channel (D-132)
  const canSwitch = (row: Automation) =>
    row.channel === "EMAIL" ? canSendEmail : canSendSms;
  const [editing, setEditing] = useState<Automation | "new" | null>(null);
  const [form, setForm] = useState<AutomationInput>(BLANK);
  const [unit, setUnit] = useState(1);
  const [error, setError] = useState<string | null>(null);
  const [report, setReport] = useState<{
    name: string;
    data: MessageReport;
  } | null>(null);

  const list = useQuery({
    queryKey: [queryKeys.automations],
    queryFn: campaignsApi.automations,
    staleTime: queryStaleTimeMap[queryKeys.automations],
  });
  const audiences = useQuery({
    queryKey: [queryKeys.audiences],
    queryFn: campaignsApi.audiences,
    staleTime: queryStaleTimeMap[queryKeys.audiences],
  });
  const promotions = useQuery({
    queryKey: ["promotions-for-campaigns"],
    queryFn: promotionApi.getChoices,
  });
  const refresh = () =>
    queryClient.invalidateQueries({ queryKey: [queryKeys.automations] });
  const set = (change: Partial<AutomationInput>) =>
    setForm((f) => ({ ...f, ...change }));
  const isEmail = form.channel === "EMAIL";
  const transactional =
    TRIGGERS.find((t) => t.value === form.trigger)?.transactional ?? false;

  const save = useMutation({
    mutationFn: () => {
      const input: AutomationInput = {
        ...form,
        name: form.name.trim(),
        offer_url: form.offer_url?.trim() || null,
        subject: isEmail ? (form.subject ?? "").trim() : null,
        sender_id: isEmail ? null : form.sender_id,
        // an email always carries its own unsubscribe link
        opt_out_link: isEmail ? false : form.opt_out_link,
      };
      return editing && editing !== "new"
        ? campaignsApi.updateAutomation(editing.id, input)
        : campaignsApi.createAutomation(input);
    },
    onSuccess: () => {
      setEditing(null);
      refresh();
      messageApi?.success("Automation saved");
    },
    onError: (e) =>
      setError(getErrorMessage(e, "Could not save the automation.")),
  });
  const toggle = useMutation({
    mutationFn: ({
      id,
      action,
    }: {
      id: number;
      action: "activate" | "pause";
    }) => campaignsApi.actAutomation(id, action),
    onSuccess: (_d, v) => {
      refresh();
      messageApi?.success(
        v.action === "activate" ? "Automation is on" : "Automation is paused",
      );
    },
    onError: (e) =>
      messageApi?.error(getErrorMessage(e, "That did not work. Try again.")),
  });
  const remove = useMutation({
    mutationFn: (id: number) => campaignsApi.removeAutomation(id),
    onSuccess: () => {
      refresh();
      messageApi?.success("Automation deleted");
    },
    onError: (e) =>
      messageApi?.error(getErrorMessage(e, "Could not delete the automation.")),
  });
  const open = (row: Automation | "new") => {
    setError(null);
    // A plan with email but no SMS starts a new automation as an email one
    const base =
      row === "new"
        ? { ...BLANK, channel: emailPlan && !smsPlan ? "EMAIL" : BLANK.channel }
        : { ...row };
    setForm(base);
    setUnit(
      base.delay_minutes % 1440 === 0 && base.delay_minutes
        ? 1440
        : base.delay_minutes % 60 === 0 && base.delay_minutes
          ? 60
          : 1,
    );
    setEditing(row);
  };
  const showReport = async (row: Automation) => {
    try {
      setReport({
        name: row.name,
        data: await campaignsApi.automationReport(row.id),
      });
    } catch (e) {
      messageApi?.error(getErrorMessage(e, "Could not load the report."));
    }
  };

  return (
    <>
      {setPageTitle("Automations")}
      <PageTitle
        title="Automations"
        breadcrumbs={[
          { title: "Dashboard", href: "/" },
          { title: "Automations" },
        ]}
        rightSection={
          canCreate ? (
            <Button type="primary" onClick={() => open("new")}>
              New automation
            </Button>
          ) : undefined
        }
      />
      <Card>
        {list.isError ? (
          <p role="alert">
            {getErrorMessage(list.error, "Could not load the automations.")}
          </p>
        ) : (
          <Table<Automation>
            size="small"
            rowKey="id"
            loading={list.isLoading}
            pagination={false}
            scroll={{ x: true }}
            dataSource={list.data ?? []}
            locale={{ emptyText: "No automations yet" }}
            columns={[
              { title: "Name", dataIndex: "name" },
              {
                title: "Sent by",
                dataIndex: "channel",
                render: (c: Automation["channel"]) =>
                  c === "EMAIL" ? "Email" : "SMS",
              },
              {
                title: "When",
                dataIndex: "trigger",
                render: (t: AutomationTrigger) =>
                  TRIGGERS.find((x) => x.value === t)?.label ?? t,
              },
              {
                title: "Status",
                dataIndex: "status",
                render: (s: Automation["status"]) => (
                  <Tag color={s === "ACTIVE" ? "green" : "default"}>
                    {s === "ACTIVE"
                      ? "On"
                      : s === "PAUSED"
                        ? "Paused"
                        : "Draft"}
                  </Tag>
                ),
              },
              {
                title: "Messages",
                dataIndex: "occurrences",
                render: (o: Automation["occurrences"]) =>
                  `${o?.DONE ?? 0} sent, ${o?.PENDING ?? 0} waiting, ${o?.SKIPPED ?? 0} skipped`,
              },
              {
                title: "",
                key: "actions",
                render: (_: unknown, row) => (
                  <Space wrap>
                    {canSwitch(row) && row.status !== "ACTIVE" ? (
                      <Button
                        type="link"
                        onClick={() =>
                          toggle.mutate({ id: row.id, action: "activate" })
                        }
                      >
                        Turn on
                      </Button>
                    ) : null}
                    {canSwitch(row) && row.status === "ACTIVE" ? (
                      <Button
                        type="link"
                        onClick={() =>
                          toggle.mutate({ id: row.id, action: "pause" })
                        }
                      >
                        Pause
                      </Button>
                    ) : null}
                    <Button type="link" onClick={() => showReport(row)}>
                      Report
                    </Button>
                    {canCreate && row.status !== "ACTIVE" ? (
                      <>
                        <Button type="link" onClick={() => open(row)}>
                          Edit
                        </Button>
                        <Popconfirm
                          title="Delete this automation?"
                          onConfirm={() => remove.mutate(row.id)}
                        >
                          <Button type="link" danger>
                            Delete
                          </Button>
                        </Popconfirm>
                      </>
                    ) : null}
                  </Space>
                ),
              },
            ]}
          />
        )}
      </Card>
      <Modal
        open={editing !== null}
        title={editing === "new" ? "New automation" : "Edit automation"}
        onCancel={() => setEditing(null)}
        onOk={() => save.mutate()}
        okText="Save"
        confirmLoading={save.isPending}
        okButtonProps={{
          disabled:
            !form.name.trim() ||
            !form.body.trim() ||
            (isEmail && !(form.subject ?? "").trim()),
        }}
        width={640}
      >
        <Form layout="vertical">
          <Form.Item label="Name">
            <Input
              aria-label="Automation name"
              value={form.name}
              maxLength={100}
              onChange={(e) => set({ name: e.target.value })}
            />
          </Form.Item>
          <Form.Item label="Send by">
            <Radio.Group
              aria-label="Send by"
              disabled={editing !== "new"}
              value={form.channel}
              onChange={(e) =>
                set({
                  channel: e.target.value as Automation["channel"],
                  ...(e.target.value === "EMAIL"
                    ? { sender_id: null, opt_out_link: false }
                    : { subject: null }),
                })
              }
              options={[
                {
                  value: "SMS",
                  label: smsPlan ? "SMS" : "SMS (not in your plan)",
                  disabled: !smsPlan,
                },
                {
                  value: "EMAIL",
                  label: emailPlan ? "Email" : "Email (not in your plan)",
                  disabled: !emailPlan,
                },
              ]}
            />
          </Form.Item>
          <Form.Item label="Send when">
            <Select
              aria-label="Send when"
              value={form.trigger}
              onChange={(trigger) =>
                set({
                  trigger,
                  params: {},
                  ...(TRIGGERS.find((t) => t.value === trigger)?.transactional
                    ? {
                        promotion_id: null,
                        unique_codes: false,
                        offer_url: null,
                        opt_out_link: false,
                      }
                    : {}),
                })
              }
              options={TRIGGERS.map(({ value, label }) => ({ value, label }))}
            />
          </Form.Item>
          <TriggerParams value={form} onChange={set} />
          {form.trigger === "AFTER_SALE" ||
          form.trigger === "ORDER_STATUS" ||
          form.trigger === "DUE_REMINDER" ? (
            <Form.Item label="Wait before sending">
              <Space.Compact>
                <InputNumber
                  aria-label="Wait"
                  min={0}
                  value={form.delay_minutes / unit}
                  onChange={(v) =>
                    set({ delay_minutes: Math.round((v ?? 0) * unit) })
                  }
                />
                <Select
                  aria-label="Wait unit"
                  value={unit}
                  onChange={(u) => {
                    set({
                      delay_minutes: Math.round(
                        (form.delay_minutes / unit) * u,
                      ),
                    });
                    setUnit(u);
                  }}
                  options={DELAY_UNITS}
                />
              </Space.Compact>
            </Form.Item>
          ) : null}
          <Space wrap className="mb-4">
            <label className="flex flex-col gap-1">
              <span>Only from (optional)</span>
              <Input
                type="date"
                aria-label="Only from"
                value={form.window_start?.slice(0, 10) ?? ""}
                onChange={(e) =>
                  set({
                    window_start: e.target.value
                      ? new Date(
                          `${e.target.value}T00:00:00+06:00`,
                        ).toISOString()
                      : null,
                  })
                }
              />
            </label>
            <label className="flex flex-col gap-1">
              <span>Until (optional)</span>
              <Input
                type="date"
                aria-label="Until"
                value={form.window_end?.slice(0, 10) ?? ""}
                onChange={(e) =>
                  set({
                    window_end: e.target.value
                      ? new Date(
                          `${e.target.value}T00:00:00+06:00`,
                        ).toISOString()
                      : null,
                  })
                }
              />
            </label>
          </Space>
          <Form.Item label="Only for this audience (optional)">
            <Select
              allowClear
              aria-label="Audience"
              value={form.segment_id ?? undefined}
              onChange={(v) => set({ segment_id: v ?? null })}
              options={(audiences.data ?? []).map((a) => ({
                value: a.id,
                label: a.name,
              }))}
            />
          </Form.Item>
          {isEmail ? (
            <Form.Item label="Subject">
              <Input
                aria-label="Subject"
                value={form.subject ?? ""}
                maxLength={150}
                onChange={(e) => set({ subject: e.target.value })}
              />
            </Form.Item>
          ) : null}
          <Form.Item label={isEmail ? "Email text" : "Message"}>
            <MessageBodyField
              email={isEmail}
              rows={isEmail ? 8 : undefined}
              value={form.body}
              onChange={(body) => set({ body })}
              variables={
                transactional
                  ? [
                      "customer_name",
                      "shop_name",
                      "due_amount",
                      "last_purchase_date",
                      "points",
                    ]
                  : undefined
              }
            />
          </Form.Item>
          {transactional ? (
            <p>
              This message is about the customer's own order or balance, so it
              goes as a service message and cannot carry an offer.
            </p>
          ) : (
            <Space direction="vertical" style={{ width: "100%" }}>
              <Select
                allowClear
                aria-label="Promotion"
                placeholder="Offer (optional)"
                value={form.promotion_id ?? undefined}
                onChange={(v) =>
                  set({
                    promotion_id: v ?? null,
                    ...(v ? {} : { unique_codes: false }),
                  })
                }
                options={(promotions.data ?? []).map((p) => ({
                  value: p.id,
                  label: p.name,
                }))}
              />
              <label className="flex items-center gap-2">
                <Switch
                  aria-label="A single-use code for each customer"
                  disabled={!form.promotion_id}
                  checked={form.unique_codes}
                  onChange={(on) => set({ unique_codes: on })}
                />
                A single-use code for each customer
              </label>
              <Input
                aria-label="Offer page address"
                placeholder="https://your-shop.example/offer"
                value={form.offer_url ?? ""}
                onChange={(e) => set({ offer_url: e.target.value })}
              />
              {isEmail ? (
                <p>
                  Sent in your shop&apos;s name; replies go to your shop email.
                  Every email has an unsubscribe link, and a customer who
                  unsubscribes is not emailed again by your shop. Emails count
                  against your plan&apos;s monthly email allowance and stop when
                  it is used up.
                </p>
              ) : (
                <label className="flex items-center gap-2">
                  <Switch
                    aria-label="Add a stop-messages link"
                    checked={form.opt_out_link}
                    onChange={(on) => set({ opt_out_link: on })}
                  />
                  Add a link so customers can stop messages
                </label>
              )}
            </Space>
          )}
        </Form>
        {error ? <p role="alert">{error}</p> : null}
      </Modal>
      <Modal
        open={report !== null}
        title={report ? `Report: ${report.name}` : ""}
        footer={null}
        onCancel={() => setReport(null)}
      >
        {report ? (
          <ul>
            <li>Messages made: {report.data.recipients}</li>
            <li>
              Sent: {report.data.sent}, delivered: {report.data.delivered}
            </li>
            <li>
              Held back: {report.data.held_back}, failed: {report.data.failed}
            </li>
            <li>Cost: {formatPoisha(report.data.cost_poisha)}</li>
            <li>
              Clicks: {report.data.clicks}, codes used:{" "}
              {report.data.codes_redeemed} of {report.data.codes_made}
            </li>
            <li>
              Sales after a click or code ({report.data.attribution_days} days):{" "}
              {report.data.sales_attributed}
            </li>
          </ul>
        ) : null}
      </Modal>
    </>
  );
}
