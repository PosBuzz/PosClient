import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Alert,
  Button,
  Card,
  Checkbox,
  Input,
  Radio,
  Select,
  Space,
  Switch,
} from "antd";
import { useEffect, useMemo, useState } from "react";
import { smsApi } from "../../api/sms-api";
import LowBalanceBanner from "../../components/LowBalanceBanner";
import PageTitle from "../../components/PageTitle";
import { PlanFeatures } from "../../constants/planFeatures";
import { queryKeys, queryStaleTimeMap } from "../../constants/queryKeys";
import { usePlanFeatures } from "../../hooks/usePlanFeatures";
import { useAuthStore } from "../../stores/authStore";
import type {
  InvoiceChannel,
  InvoiceSettings,
  InvoiceSettingsChange,
} from "../../types/sms.types";
import { getErrorMessage } from "../../utils/api-error";
import {
  INVOICE_SAMPLE,
  invoiceTemplateProblem,
  renderInvoiceTemplate,
} from "../../utils/invoice-template";
import { setPageTitle } from "../../utils/setPageTitle";
import { formatPoisha } from "../../utils/sms-money";
import { countSegments } from "../../utils/sms-segments";
import { useMessageStore } from "../../stores/messageStore";

type Mode = "default" | "on" | "off";
const modeOf = (enabled: boolean | null): Mode =>
  enabled === null ? "default" : enabled ? "on" : "off";
const enabledOf = (mode: Mode) => (mode === "default" ? null : mode === "on");

interface Draft {
  mode: Mode;
  channel: InvoiceChannel;
  excludeWalkIn: boolean;
  disabledBranchIds: number[];
  template: string;
  senderId: string | undefined;
  sendOnReturn: boolean;
}

const toDraft = (s: InvoiceSettings): Draft => ({
  mode: modeOf(s.enabled),
  channel: s.channel,
  excludeWalkIn: s.exclude_walk_in,
  disabledBranchIds: s.disabled_branch_ids,
  template: s.template ?? s.default_template,
  senderId: s.sender_id ?? undefined,
  sendOnReturn: s.send_on_return,
});

/** Messaging → Digital invoice: when a customer gets their invoice by SMS or email, and what the message says. */
export default function DigitalInvoiceSettings() {
  const queryClient = useQueryClient();
  const { messageApi } = useMessageStore();
  const shopName = useAuthStore((s) => s.user?.company_name);
  const settings = useQuery({
    queryKey: [queryKeys.invoiceSettings],
    queryFn: smsApi.invoiceSettings,
    staleTime: queryStaleTimeMap[queryKeys.invoiceSettings],
  });
  // Sender IDs, the SMS price and the SMS credit belong to the SMS feature; an email-only plan must not ask for them
  const { hasFeature } = usePlanFeatures();
  const smsPlan = hasFeature(PlanFeatures.messagingSms);
  const senders = useQuery({
    queryKey: [queryKeys.smsSenderIds],
    queryFn: smsApi.senderIds,
    enabled: smsPlan,
    staleTime: queryStaleTimeMap[queryKeys.smsSenderIds],
  });
  const [draft, setDraft] = useState<Draft | null>(null);
  useEffect(() => {
    if (settings.data) setDraft(toDraft(settings.data));
  }, [settings.data]);

  const data = settings.data;
  const assigned = (senders.data ?? []).filter((s) => s.assigned && s.active);
  const chosen = assigned.find((s) => s.sender === draft?.senderId);
  const masked = chosen ? chosen.masked : false;

  const text = useMemo(
    () =>
      data && draft
        ? renderInvoiceTemplate(draft.template, {
            shop: shopName ?? INVOICE_SAMPLE.shop,
            link: data.sample_link,
            number: INVOICE_SAMPLE.number,
            total: INVOICE_SAMPLE.total,
          })
        : "",
    [data, draft, shopName],
  );
  const count = useMemo(() => countSegments(text), [text]);
  const problem =
    data && draft
      ? invoiceTemplateProblem(
          draft.template,
          data.template_max_length,
          data.placeholders,
        )
      : null;
  const quote = useQuery({
    queryKey: ["invoice-quote", text, masked],
    queryFn: () => smsApi.quote(text, masked, "T"),
    enabled: smsPlan && !!data && text.trim().length > 0 && !problem,
    staleTime: queryStaleTimeMap[queryKeys.smsPrices],
  });

  const save = useMutation({
    mutationFn: (change: InvoiceSettingsChange) =>
      smsApi.updateInvoiceSettings(change),
    onSuccess: () => {
      messageApi?.success("Digital invoice settings saved.");
      queryClient.invalidateQueries({ queryKey: [queryKeys.invoiceSettings] });
    },
  });

  if (settings.isError) {
    return (
      <Alert
        type="error"
        message={getErrorMessage(
          settings.error,
          "Could not load the digital invoice settings.",
        )}
      />
    );
  }
  if (!data || !draft) return null;

  const patch = (change: Partial<Draft>) => setDraft({ ...draft, ...change });
  const usesSms = draft.channel !== "EMAIL";
  const submit = () => {
    if (problem && usesSms) return;
    save.mutate({
      enabled: enabledOf(draft.mode),
      channel: draft.channel,
      exclude_walk_in: draft.excludeWalkIn,
      disabled_branch_ids: draft.disabledBranchIds,
      // An email-only shop may leave a broken SMS text unsaved
      ...(problem
        ? {}
        : {
            template:
              draft.template.trim() === data.default_template
                ? null
                : draft.template.trim(),
          }),
      sender_id: draft.senderId ?? null,
      send_on_return: draft.sendOnReturn,
    });
  };

  return (
    <>
      {setPageTitle("Digital invoice")}
      <PageTitle
        title="Digital invoice"
        breadcrumbs={[
          { title: "Dashboard", href: "/" },
          smsPlan
            ? { title: "Messaging settings", href: "/messaging/settings" }
            : { title: "Messaging" },
          { title: "Digital invoice" },
        ]}
      />
      {smsPlan ? <LowBalanceBanner /> : null}
      <Alert
        className="mb-4!"
        type={data.effective_enabled ? "success" : "info"}
        showIcon
        message={
          data.effective_enabled
            ? "Customers get their invoice by message right after a sale."
            : "Invoices are not being sent right now."
        }
        description={
          data.enabled === null
            ? "Default rule: invoices are sent while your SMS credit is above zero. At zero nothing is sent."
            : undefined
        }
      />
      <Card title="When to send" className="mb-4!">
        <Radio.Group
          aria-label="When to send invoices"
          value={draft.mode}
          onChange={(e) => patch({ mode: e.target.value as Mode })}
        >
          <Space direction="vertical">
            <Radio value="default">Default: send while I have SMS credit</Radio>
            <Radio value="on">
              Always send (a sale with no credit shows "Not sent: no balance" in
              the message log)
            </Radio>
            <Radio value="off">Do not send invoices</Radio>
          </Space>
        </Radio.Group>
        <div className="mt-4">
          <Switch
            aria-label="Skip sales without a customer"
            checked={draft.excludeWalkIn}
            onChange={(value) => patch({ excludeWalkIn: value })}
          />{" "}
          Skip walk-in sales (no customer record and no name)
        </div>
        <div className="mt-4">
          <Switch
            aria-label="Send an updated invoice after a return or exchange"
            checked={draft.sendOnReturn}
            onChange={(value) => patch({ sendOnReturn: value })}
          />{" "}
          Send an updated invoice after a return or exchange
        </div>
        {data.branches.length > 1 ? (
          <div className="mt-4">
            <div className="mb-1">Send invoices from these branches</div>
            <Checkbox.Group
              aria-label="Branches that send invoices"
              value={data.branches
                .map((b) => b.id)
                .filter((id) => !draft.disabledBranchIds.includes(id))}
              onChange={(on) =>
                patch({
                  disabledBranchIds: data.branches
                    .map((b) => b.id)
                    .filter((id) => !on.includes(id)),
                })
              }
              options={data.branches.map((b) => ({
                value: b.id,
                label: b.name,
              }))}
            />
          </div>
        ) : null}
      </Card>
      <Card title="How" className="mb-4!">
        <Radio.Group
          aria-label="Send by"
          value={draft.channel}
          onChange={(e) => patch({ channel: e.target.value as InvoiceChannel })}
          options={[
            { value: "SMS", label: "SMS" },
            { value: "EMAIL", label: "Email" },
            { value: "BOTH", label: "SMS and email" },
          ]}
        />
        <p className="mt-2 mb-0">
          Email goes only to customers who have an email address, and costs
          nothing. An SMS is charged like any other message.
        </p>
        {usesSms ? (
          <div className="mt-4">
            <div className="mb-1">Send SMS from</div>
            <Select
              allowClear
              style={{ minWidth: 220 }}
              placeholder="Default sender"
              aria-label="Send invoice SMS from"
              value={draft.senderId}
              onChange={(value) => patch({ senderId: value })}
              options={assigned.map((s) => ({
                value: s.sender,
                label: s.masked ? `${s.sender} (brand name)` : s.sender,
              }))}
            />
          </div>
        ) : null}
      </Card>
      {usesSms ? (
        <Card title="SMS text" className="mb-4!">
          <Input.TextArea
            aria-label="Invoice message"
            rows={3}
            value={draft.template}
            onChange={(e) => patch({ template: e.target.value })}
          />
          <Space className="mt-2" wrap>
            {data.placeholders.map((token) => (
              <Button
                key={token}
                size="small"
                onClick={() => patch({ template: `${draft.template}${token}` })}
              >
                {token}
              </Button>
            ))}
            <Button
              size="small"
              onClick={() => patch({ template: data.default_template })}
            >
              Use the standard message
            </Button>
          </Space>
          {problem ? (
            <Alert
              className="mt-3!"
              type="error"
              role="alert"
              message={problem}
            />
          ) : (
            <>
              <div className="mt-3">
                <strong>Preview:</strong> {text}
              </div>
              <div className="mt-1">
                {count.units} characters, {count.segments}{" "}
                {count.segments === 1 ? "part" : "parts"} ({count.encoding},{" "}
                {count.perSegment} per part)
              </div>
              {count.encoding === "UCS-2" ? (
                <div>
                  Bangla letters and emoji use more space, so each part is
                  shorter. An English message is cheaper.
                </div>
              ) : null}
              {quote.data ? (
                <Alert
                  className="mt-3!"
                  type="info"
                  message={`Cost per invoice: ${formatPoisha(quote.data.totalPoisha)} (${quote.data.segments} ${
                    quote.data.segments === 1 ? "part" : "parts"
                  } × ${formatPoisha(quote.data.unitPoisha)})`}
                />
              ) : null}
            </>
          )}
        </Card>
      ) : null}
      {save.isError ? (
        <Alert
          className="mb-4!"
          type="error"
          role="alert"
          message={getErrorMessage(
            save.error,
            "The settings could not be saved.",
          )}
        />
      ) : null}
      <Button
        type="primary"
        onClick={submit}
        loading={save.isPending}
        disabled={!!problem && usesSms}
      >
        Save
      </Button>
    </>
  );
}
