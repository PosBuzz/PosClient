import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Alert,
  Button,
  Card,
  Descriptions,
  Form,
  Input,
  Radio,
  Select,
  Space,
  Statistic,
  Switch,
  Table,
  Tag,
} from "antd";
import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { campaignsApi } from "../../api/campaigns-api";
import { promotionApi } from "../../api/promotion-api";
import { smsApi } from "../../api/sms-api";
import MessageBodyField from "../../components/messaging/MessageBodyField";
import PageTitle from "../../components/PageTitle";
import { Permissions } from "../../constants/permissions";
import { queryKeys, queryStaleTimeMap } from "../../constants/queryKeys";
import { useCan } from "../../hooks/useCan";
import { usePlanFeatures } from "../../hooks/usePlanFeatures";
import { PlanFeatures } from "../../constants/planFeatures";
import { useMessageStore } from "../../stores/messageStore";
import type {
  Campaign,
  CampaignEstimate,
  CampaignInput,
  CampaignKind,
  Recurrence,
} from "../../types/campaigns.types";
import { getErrorMessage } from "../../utils/api-error";
import { setPageTitle } from "../../utils/setPageTitle";
import { formatPoisha } from "../../utils/sms-money";
import { KIND_LABEL, STATUS_LABEL } from "./campaigns";
import EmailAllowanceUsage from "./EmailAllowanceUsage";

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const EDITABLE = ["DRAFT", "SCHEDULED", "PAUSED"];
const newKey = () => globalThis.crypto.randomUUID();

/** `10:30` from minutes after midnight, and back */
export const toTime = (minute: number | null | undefined) =>
  minute === null || minute === undefined
    ? ""
    : `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
export const fromTime = (text: string): number | null => {
  const match = /^(\d{1,2}):(\d{2})$/.exec(text);
  if (!match) return null;
  const minute = Number(match[1]) * 60 + Number(match[2]);
  return minute <= 1439 ? minute : null;
};
const dayText = (iso: string | null) => (iso ? iso.slice(0, 10) : "");
/** A Dhaka calendar day as the start of that day, in UTC for the API */
const dhakaDayStart = (day: string) =>
  day ? new Date(`${day}T00:00:00+06:00`).toISOString() : null;

const BLANK: CampaignInput = {
  name: "",
  kind: "ONE_TIME",
  channel: "SMS",
  subject: null,
  body: "",
  segment_id: null,
  sender_id: null,
  promotion_id: null,
  unique_codes: false,
  offer_url: null,
  opt_out_link: false,
  start_at: null,
  end_at: null,
  send_minute: 600,
  recurrence: { frequency: "WEEKLY", minute: 600, weekdays: [5] },
};

/** Messaging → Campaigns → one campaign: write it, see the audience and cost live, test it, send it, and read how it did. */
export default function CampaignEdit() {
  const { id } = useParams();
  const campaignId = id && id !== "new" ? Number(id) : null;
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { messageApi } = useMessageStore();
  const canCreate = useCan(Permissions.campaigns_create);
  const canSendSms = useCan(Permissions.campaigns_send);
  const canSendEmail = useCan(Permissions.campaigns_send_email);
  const { hasFeature, isLoading: featuresLoading } = usePlanFeatures();
  const emailPlan = hasFeature(PlanFeatures.messagingEmail);
  const smsPlan = hasFeature(PlanFeatures.messagingSms);
  const [form, setForm] = useState<CampaignInput>(BLANK);
  const [estimate, setEstimate] = useState<CampaignEstimate | null>(null);
  const [estimateError, setEstimateError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [testPhone, setTestPhone] = useState("");
  const [testEmail, setTestEmail] = useState("");
  const [testResult, setTestResult] = useState<string | null>(null);
  const testKey = useRef(newKey());

  const existing = useQuery({
    queryKey: [queryKeys.campaign, campaignId],
    queryFn: () => campaignsApi.get(campaignId as number),
    enabled: campaignId !== null,
    staleTime: queryStaleTimeMap[queryKeys.campaign],
  });
  const campaign: Campaign | undefined = existing.data;
  // A plan with email but no SMS starts a new campaign as an email one (SMS is not offered)
  const emailOnly = emailPlan && !smsPlan;
  useEffect(() => {
    if (campaignId === null && emailOnly) {
      setForm((f) => (f.channel === "EMAIL" ? f : { ...f, channel: "EMAIL" }));
    }
  }, [campaignId, emailOnly]);
  useEffect(() => {
    if (!campaign) return;
    setForm({
      name: campaign.name,
      kind: campaign.kind,
      channel: campaign.channel,
      subject: campaign.subject,
      body: campaign.body,
      template_id: campaign.template_id,
      segment_id: campaign.segment_id,
      sender_id: campaign.sender_id,
      promotion_id: campaign.promotion_id,
      unique_codes: campaign.unique_codes,
      offer_url: campaign.offer_url,
      opt_out_link: campaign.opt_out_link,
      start_at: campaign.start_at,
      end_at: campaign.end_at,
      send_minute: campaign.send_minute ?? 600,
      recurrence: campaign.recurrence ?? BLANK.recurrence,
    });
  }, [campaign]);

  const audiences = useQuery({
    queryKey: [queryKeys.audiences],
    queryFn: campaignsApi.audiences,
    staleTime: queryStaleTimeMap[queryKeys.audiences],
  });
  const templates = useQuery({
    queryKey: [queryKeys.messageTemplates],
    queryFn: campaignsApi.templates,
    staleTime: queryStaleTimeMap[queryKeys.messageTemplates],
  });
  const promotions = useQuery({
    queryKey: ["promotions-for-campaigns"],
    queryFn: promotionApi.getChoices,
  });
  const senders = useQuery({
    queryKey: [queryKeys.smsSenderIds],
    queryFn: smsApi.senderIds,
    staleTime: queryStaleTimeMap[queryKeys.smsSenderIds],
    enabled: smsPlan,
  });
  const assigned = (senders.data ?? []).filter((s) => s.assigned && s.active);

  const editable = campaign ? EDITABLE.includes(campaign.status) : true;
  const isEmail = form.channel === "EMAIL";
  // Sending needs the permission of the campaign's channel (D-112)
  const canSend = isEmail ? canSendEmail : canSendSms;
  const set = (change: Partial<CampaignInput>) =>
    setForm((f) => ({ ...f, ...change }));

  // Live audience size and cost, a moment after the last change
  const estimateInput = useMemo(
    () => ({
      channel: form.channel ?? "SMS",
      body: form.body,
      segment_id: form.segment_id ?? null,
      sender_id: isEmail ? null : (form.sender_id ?? null),
      opt_out_link: form.opt_out_link ?? false,
    }),
    [
      form.channel,
      form.body,
      form.segment_id,
      form.sender_id,
      form.opt_out_link,
      isEmail,
    ],
  );
  useEffect(() => {
    // Not before the plan is known: an email-only plan flips the channel to EMAIL once its features arrive
    if (!canCreate || !editable || featuresLoading) return;
    let live = true;
    const timer = setTimeout(() => {
      campaignsApi
        .estimate(estimateInput)
        .then((e) => {
          if (live) {
            setEstimate(e);
            setEstimateError(null);
          }
        })
        .catch((e) => {
          if (live) {
            setEstimateError(
              getErrorMessage(e, "Could not work out the cost."),
            );
          }
        });
    }, 400);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [estimateInput, canCreate, editable, featuresLoading]);

  const payload = (): CampaignInput => ({
    ...form,
    name: form.name.trim(),
    offer_url: form.offer_url?.trim() || null,
    sender_id: isEmail ? null : form.sender_id || null,
    subject: isEmail ? (form.subject ?? "").trim() : null,
    opt_out_link: isEmail ? false : form.opt_out_link,
    ...(form.kind === "PERIOD" ? {} : { send_minute: null }),
    ...(form.kind === "RECURRING" ? {} : { recurrence: null }),
  });
  const save = useMutation({
    mutationFn: () =>
      campaignId
        ? campaignsApi.update(campaignId, payload())
        : campaignsApi.create(payload()),
    onSuccess: (saved) => {
      queryClient.invalidateQueries({ queryKey: [queryKeys.campaigns] });
      queryClient.invalidateQueries({ queryKey: [queryKeys.campaign] });
      messageApi?.success("Campaign saved");
      setError(null);
      if (!campaignId) navigate(`/messaging/campaigns/${saved.id}`);
    },
    onError: (e) =>
      setError(getErrorMessage(e, "Could not save the campaign.")),
  });
  const act = useMutation({
    mutationFn: (action: "send" | "pause" | "resume" | "cancel") =>
      campaignsApi.act(campaignId as number, action),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: [queryKeys.campaigns] });
      queryClient.invalidateQueries({ queryKey: [queryKeys.campaign] });
      messageApi?.success("Done");
      setError(null);
    },
    onError: (e) =>
      setError(getErrorMessage(e, "That did not work. Try again.")),
  });
  const test = useMutation({
    mutationFn: () =>
      campaignsApi.testSend(
        campaignId as number,
        isEmail ? { email: testEmail.trim() } : { phone: testPhone.trim() },
        testKey.current,
      ),
    onSuccess: (r) => {
      testKey.current = newKey();
      setTestResult(
        ["accepted", "duplicate", "sent", "queued"].includes(r.status)
          ? isEmail
            ? "Test email sent."
            : "Test message sent."
          : `Test not sent (${r.status.replace(/_/g, " ")}).`,
      );
    },
    onError: (e) =>
      setTestResult(getErrorMessage(e, "Could not send the test.")),
  });

  const recurrence: Recurrence = form.recurrence ?? {
    frequency: "DAILY",
    minute: 600,
  };
  const setRecurrence = (change: Partial<Recurrence>) =>
    set({ recurrence: { ...recurrence, ...change } });
  const allowanceUsedUp =
    isEmail &&
    estimate?.email_allowance?.remaining !== null &&
    estimate?.email_allowance?.remaining !== undefined &&
    estimate.email_allowance.remaining <= 0;
  const blocked =
    (estimate !== null && estimate.shortfall_poisha > 0) || allowanceUsedUp;
  const title = campaign ? campaign.name : "New campaign";

  return (
    <>
      {setPageTitle(title)}
      <PageTitle
        title={title}
        breadcrumbs={[
          { title: "Dashboard", href: "/" },
          { title: "Campaigns", href: "/messaging/campaigns" },
          { title: title },
        ]}
      />
      {existing.isError ? (
        <p role="alert">
          {getErrorMessage(existing.error, "Could not load the campaign.")}
        </p>
      ) : null}
      {isEmail ? <EmailAllowanceUsage className="mb-4" /> : null}
      {campaign?.status === "PAUSED" && campaign.runs?.[0]?.error ? (
        <Alert
          className="mb-4"
          type="warning"
          showIcon
          message={campaign.runs[0].error}
        />
      ) : null}
      {campaign ? (
        <Card className="mb-4">
          <Space wrap>
            <Tag>{STATUS_LABEL[campaign.status]}</Tag>
            <span>{campaign.channel === "EMAIL" ? "Email" : "SMS"}</span>
            <span>{KIND_LABEL[campaign.kind]}</span>
            {campaign.next_run_at ? (
              <span>
                Next send: {new Date(campaign.next_run_at).toLocaleString()}
              </span>
            ) : null}
          </Space>
        </Card>
      ) : null}
      {campaignId && campaign && campaign.status !== "DRAFT" ? (
        <Results
          id={campaignId}
          runs={campaign.runs ?? []}
          email={campaign.channel === "EMAIL"}
        />
      ) : null}
      <Card className="mb-4">
        <Form layout="vertical" onFinish={() => save.mutate()}>
          <Form.Item label="Name">
            <Input
              aria-label="Campaign name"
              value={form.name}
              disabled={!editable}
              maxLength={100}
              onChange={(e) => set({ name: e.target.value })}
            />
          </Form.Item>
          <Form.Item label="Send by">
            <Radio.Group
              disabled={!editable || campaignId !== null}
              value={form.channel ?? "SMS"}
              onChange={(e) =>
                set({
                  channel: e.target.value as CampaignInput["channel"],
                  ...(e.target.value === "EMAIL" ? { sender_id: null } : {}),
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
          <Form.Item label="Type">
            <Radio.Group
              disabled={!editable || campaignId !== null}
              value={form.kind}
              onChange={(e) => set({ kind: e.target.value as CampaignKind })}
              options={(Object.keys(KIND_LABEL) as CampaignKind[]).map((k) => ({
                value: k,
                label: KIND_LABEL[k],
              }))}
            />
          </Form.Item>
          {form.kind === "ONE_TIME" ? (
            <Form.Item label="Send on (leave empty to send now)">
              <Input
                type="datetime-local"
                aria-label="Send on"
                disabled={!editable}
                value={form.start_at ? toLocal(form.start_at) : ""}
                onChange={(e) =>
                  set({
                    start_at: e.target.value
                      ? new Date(e.target.value).toISOString()
                      : null,
                  })
                }
              />
            </Form.Item>
          ) : (
            <Space wrap className="mb-4">
              <label className="flex flex-col gap-1">
                <span>First day</span>
                <Input
                  type="date"
                  aria-label="First day"
                  disabled={!editable}
                  value={dayText(form.start_at ?? null)}
                  onChange={(e) =>
                    set({ start_at: dhakaDayStart(e.target.value) })
                  }
                />
              </label>
              <label className="flex flex-col gap-1">
                <span>Last day</span>
                <Input
                  type="date"
                  aria-label="Last day"
                  disabled={!editable}
                  value={dayText(form.end_at ?? null)}
                  onChange={(e) =>
                    set({ end_at: dhakaDayStart(e.target.value) })
                  }
                />
              </label>
              {form.kind === "PERIOD" ? (
                <label className="flex flex-col gap-1">
                  <span>Send at (Dhaka time)</span>
                  <Input
                    type="time"
                    aria-label="Send at"
                    disabled={!editable}
                    value={toTime(form.send_minute)}
                    onChange={(e) =>
                      set({ send_minute: fromTime(e.target.value) })
                    }
                  />
                </label>
              ) : null}
            </Space>
          )}
          {form.kind === "RECURRING" ? (
            <Space wrap className="mb-4" align="end">
              <label className="flex flex-col gap-1">
                <span>Repeats</span>
                <Select
                  aria-label="Repeats"
                  disabled={!editable}
                  style={{ width: 160 }}
                  value={recurrence.frequency}
                  onChange={(frequency) => setRecurrence({ frequency })}
                  options={[
                    { value: "DAILY", label: "Every day" },
                    { value: "WEEKLY", label: "Every week" },
                    { value: "MONTHLY", label: "Every month" },
                    { value: "CRON", label: "Advanced (cron)" },
                  ]}
                />
              </label>
              {recurrence.frequency === "CRON" ? (
                <label className="flex flex-col gap-1">
                  <span>Cron (Dhaka time)</span>
                  <Input
                    aria-label="Cron"
                    disabled={!editable}
                    placeholder="0 10 * * 5"
                    value={recurrence.cron ?? ""}
                    onChange={(e) => setRecurrence({ cron: e.target.value })}
                  />
                </label>
              ) : (
                <label className="flex flex-col gap-1">
                  <span>At (Dhaka time)</span>
                  <Input
                    type="time"
                    aria-label="At"
                    disabled={!editable}
                    value={toTime(recurrence.minute)}
                    onChange={(e) =>
                      setRecurrence({
                        minute: fromTime(e.target.value) ?? undefined,
                      })
                    }
                  />
                </label>
              )}
              {recurrence.frequency === "WEEKLY" ? (
                <Select
                  mode="multiple"
                  aria-label="Days of the week"
                  disabled={!editable}
                  style={{ minWidth: 200 }}
                  value={recurrence.weekdays ?? []}
                  onChange={(weekdays) => setRecurrence({ weekdays })}
                  options={WEEKDAYS.map((label, value) => ({ value, label }))}
                />
              ) : null}
              {recurrence.frequency === "MONTHLY" ? (
                <label className="flex flex-col gap-1">
                  <span>Day of the month</span>
                  <Input
                    type="number"
                    aria-label="Day of the month"
                    min={1}
                    max={31}
                    disabled={!editable}
                    value={recurrence.day_of_month ?? ""}
                    onChange={(e) =>
                      setRecurrence({
                        day_of_month: Number(e.target.value) || undefined,
                      })
                    }
                  />
                </label>
              ) : null}
            </Space>
          ) : null}
          <Form.Item label="Audience">
            <Select
              allowClear
              aria-label="Audience"
              placeholder={
                isEmail
                  ? "Every customer with an email address"
                  : "Every customer with a mobile number"
              }
              disabled={!editable}
              value={form.segment_id ?? undefined}
              onChange={(v) => set({ segment_id: v ?? null })}
              options={(audiences.data ?? []).map((a) => ({
                value: a.id,
                label: a.name,
              }))}
            />
          </Form.Item>
          <Form.Item label="Start from a template">
            <Select
              allowClear
              aria-label="Template"
              placeholder="Choose a template"
              disabled={!editable}
              value={form.template_id ?? undefined}
              onChange={(v) => {
                const t = (templates.data ?? []).find((x) => x.id === v);
                set({ template_id: v ?? null, ...(t ? { body: t.body } : {}) });
              }}
              options={(templates.data ?? []).map((t) => ({
                value: t.id,
                label: t.name,
              }))}
            />
          </Form.Item>
          {isEmail ? (
            <Form.Item label="Subject">
              <Input
                aria-label="Subject"
                value={form.subject ?? ""}
                disabled={!editable}
                maxLength={150}
                onChange={(e) => set({ subject: e.target.value })}
              />
            </Form.Item>
          ) : null}
          <Form.Item label={isEmail ? "Email text" : "Message"}>
            {editable ? (
              <MessageBodyField
                email={isEmail}
                rows={isEmail ? 8 : 4}
                value={form.body}
                onChange={(body) => set({ body })}
              />
            ) : (
              <p style={{ whiteSpace: "pre-line" }}>{form.body}</p>
            )}
          </Form.Item>
          {isEmail ? (
            <p>
              Sent in your shop&apos;s name; replies go to your shop email.
              Every email has an unsubscribe link, and a customer who
              unsubscribes is not emailed again by your shop.
            </p>
          ) : (
            <Form.Item label="Send from">
              <Select
                allowClear
                aria-label="Send from"
                placeholder="Default sender"
                disabled={!editable}
                value={form.sender_id ?? undefined}
                onChange={(v) => set({ sender_id: v ?? null })}
                options={assigned.map((s) => ({
                  value: s.sender,
                  label: s.sender,
                }))}
              />
            </Form.Item>
          )}
          <Form.Item label="Offer (optional)">
            <Space direction="vertical" style={{ width: "100%" }}>
              <Select
                allowClear
                aria-label="Promotion"
                placeholder="Choose a promotion"
                disabled={!editable}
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
                  disabled={!editable || !form.promotion_id}
                  checked={form.unique_codes === true}
                  onChange={(on) => set({ unique_codes: on })}
                />
                A single-use code for each customer
              </label>
              <Input
                aria-label="Offer page address"
                placeholder="https://your-shop.example/offer (the link customers open)"
                disabled={!editable}
                value={form.offer_url ?? ""}
                onChange={(e) => set({ offer_url: e.target.value })}
              />
              {isEmail ? null : (
                <label className="flex items-center gap-2">
                  <Switch
                    aria-label="Add a stop-messages link"
                    disabled={!editable}
                    checked={form.opt_out_link === true}
                    onChange={(on) => set({ opt_out_link: on })}
                  />
                  Add a link so customers can stop messages
                </label>
              )}
            </Space>
          </Form.Item>
          {error ? (
            <Alert
              type="error"
              showIcon
              message={error}
              className="mb-3"
              role="alert"
            />
          ) : null}
          {editable && canCreate ? (
            <Button
              type="primary"
              htmlType="submit"
              loading={save.isPending}
              disabled={
                !form.name.trim() ||
                !form.body.trim() ||
                (isEmail && !(form.subject ?? "").trim())
              }
            >
              Save
            </Button>
          ) : null}
        </Form>
      </Card>

      {editable && canCreate ? (
        <Card title="Audience and cost" className="mb-4">
          {estimateError ? <p role="alert">{estimateError}</p> : null}
          {estimate ? (
            <>
              <Space size="large" wrap>
                <Statistic
                  title="People who will get it"
                  value={estimate.audience.reachable}
                />
                {isEmail ? null : (
                  <>
                    <Statistic
                      title="Parts per message"
                      value={estimate.segments}
                    />
                    <Statistic
                      title="Cost"
                      value={formatPoisha(estimate.estimated_total_poisha)}
                    />
                    <Statistic
                      title="Your balance"
                      value={formatPoisha(estimate.balance_poisha)}
                    />
                  </>
                )}
              </Space>
              {isEmail ? (
                <p className="mt-2">
                  Email is not charged. {estimate.audience.opted_out} customers
                  are left out: no email address, unsubscribed, or an address
                  that bounced or was reported as spam.
                </p>
              ) : estimate.audience.opted_out ? (
                <p className="mt-2">
                  {estimate.audience.opted_out} opted out and are left out.
                </p>
              ) : null}
              {estimate.email_allowance?.message ? (
                <Alert
                  className="mt-3"
                  type={estimate.email_allowance.fits ? "info" : "warning"}
                  showIcon
                  message={estimate.email_allowance.message}
                />
              ) : null}
              {estimate.shortfall_text ? (
                <Alert
                  className="mt-3"
                  type="error"
                  showIcon
                  message={estimate.shortfall_text}
                />
              ) : null}
              {estimate.sender_problem ? (
                <Alert
                  className="mt-3"
                  type="warning"
                  showIcon
                  message="This sender is not available to your shop."
                />
              ) : null}
              {estimate.warnings.map((w) => (
                <Alert
                  key={w.code}
                  className="mt-3"
                  type="warning"
                  showIcon
                  message={w.message}
                />
              ))}
              {isEmail ? null : (
                <p className="mt-3 mb-0">
                  <strong>Preview:</strong> {estimate.sample_text}
                </p>
              )}
            </>
          ) : (
            <p>
              {isEmail
                ? "Write the email to see who gets it."
                : "Write a message to see the cost."}
            </p>
          )}
        </Card>
      ) : null}

      {campaignId && canSend ? (
        <Card title="Send" className="mb-4">
          {campaign?.status === "DRAFT" ? (
            <Space direction="vertical" style={{ width: "100%" }}>
              <Space wrap>
                {isEmail ? (
                  <Input
                    aria-label="Test email address"
                    placeholder="Your own email address"
                    value={testEmail}
                    onChange={(e) => setTestEmail(e.target.value)}
                    style={{ width: 280 }}
                  />
                ) : (
                  <Input
                    aria-label="Test phone number"
                    placeholder="Your own number, 01XXXXXXXXX"
                    value={testPhone}
                    onChange={(e) => setTestPhone(e.target.value)}
                    style={{ width: 240 }}
                  />
                )}
                <Button
                  onClick={() => test.mutate()}
                  loading={test.isPending}
                  disabled={isEmail ? !testEmail.trim() : !testPhone.trim()}
                >
                  Send a test
                </Button>
              </Space>
              {testResult ? <p role="status">{testResult}</p> : null}
              <Button
                type="primary"
                loading={act.isPending}
                disabled={blocked}
                onClick={() => act.mutate("send")}
              >
                {form.kind === "ONE_TIME" && !form.start_at
                  ? "Send now"
                  : "Schedule"}
              </Button>
              {allowanceUsedUp ? (
                <p>
                  You cannot send until the email allowance resets on{" "}
                  {estimate?.email_allowance?.resets_text}.
                </p>
              ) : blocked ? (
                <p>You cannot send until the balance covers the cost.</p>
              ) : null}
            </Space>
          ) : (
            <Space wrap>
              {["SCHEDULED", "RUNNING"].includes(campaign?.status ?? "") ? (
                <Button
                  onClick={() => act.mutate("pause")}
                  loading={act.isPending}
                >
                  Pause
                </Button>
              ) : null}
              {campaign?.status === "PAUSED" ? (
                <Button
                  onClick={() => act.mutate("resume")}
                  loading={act.isPending}
                >
                  Resume
                </Button>
              ) : null}
              {campaign && campaign.status !== "CANCELLED" ? (
                <Button
                  danger
                  onClick={() => act.mutate("cancel")}
                  loading={act.isPending}
                >
                  Cancel campaign
                </Button>
              ) : null}
            </Space>
          )}
        </Card>
      ) : null}
    </>
  );
}

const toLocal = (iso: string) => {
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

function Results({
  id,
  runs,
  email,
}: {
  id: number;
  runs: Campaign["runs"];
  email: boolean;
}) {
  const report = useQuery({
    queryKey: [queryKeys.campaign, id, "report"],
    queryFn: () => campaignsApi.report(id),
    staleTime: queryStaleTimeMap[queryKeys.campaign],
  });
  const recipients = useQuery({
    queryKey: [queryKeys.campaign, id, "recipients"],
    queryFn: () => campaignsApi.recipients(id),
    staleTime: queryStaleTimeMap[queryKeys.campaign],
  });
  const r = report.data;
  return (
    <>
      <Card title="Results" className="mb-4">
        {report.isError ? (
          <p role="alert">
            {getErrorMessage(report.error, "Could not load the report.")}
          </p>
        ) : r ? (
          <>
            <Space size="large" wrap>
              <Statistic title="People" value={r.recipients} />
              <Statistic title="Sent" value={r.sent} />
              <Statistic title="Delivered" value={r.delivered} />
              {email ? (
                <>
                  <Statistic title="Bounced" value={r.bounced ?? 0} />
                  <Statistic
                    title="Reported as spam"
                    value={r.complained ?? 0}
                  />
                </>
              ) : (
                <Statistic
                  title="Sent, not delivered (charged)"
                  value={r.sent_not_delivered}
                />
              )}
              <Statistic title="Held back" value={r.held_back} />
              <Statistic title="Failed" value={r.failed} />
              {email ? null : (
                <Statistic title="Cost" value={formatPoisha(r.cost_poisha)} />
              )}
            </Space>
            <Descriptions
              className="mt-4"
              column={{ xs: 1, sm: 2 }}
              size="small"
            >
              <Descriptions.Item label="Link clicks">
                {r.clicks} ({r.clickers} people)
              </Descriptions.Item>
              <Descriptions.Item label="Codes made / used">
                {r.codes_made} / {r.codes_redeemed}
              </Descriptions.Item>
              <Descriptions.Item
                label={`Sales within ${r.attribution_days} days of a click or code`}
              >
                {r.sales_attributed} (
                {r.sales_attributed_amount.toLocaleString()})
              </Descriptions.Item>
            </Descriptions>
          </>
        ) : null}
      </Card>
      <Card title="Runs" className="mb-4">
        <Table
          size="small"
          rowKey="id"
          pagination={false}
          scroll={{ x: true }}
          dataSource={runs ?? []}
          locale={{ emptyText: "Nothing sent yet" }}
          columns={[
            {
              title: "For",
              dataIndex: "scheduled_for",
              render: (v: string) => new Date(v).toLocaleString(),
            },
            { title: "Status", dataIndex: "status" },
            { title: "Sent", dataIndex: "accepted", align: "right" },
            { title: "Held back", dataIndex: "skipped", align: "right" },
            { title: "Failed", dataIndex: "failed", align: "right" },
            {
              title: "Note",
              dataIndex: "error",
              render: (v: string | null) => v ?? "",
            },
          ]}
        />
      </Card>
      <Card title="People">
        <Table
          size="small"
          rowKey="id"
          pagination={false}
          scroll={{ x: true }}
          dataSource={recipients.data?.items ?? []}
          locale={{ emptyText: "Nobody yet" }}
          columns={[
            {
              title: "Name",
              dataIndex: "customer_name",
              render: (v: string | null) => v ?? "-",
            },
            {
              title: email ? "Email" : "Phone",
              key: "contact",
              render: (
                _: unknown,
                row: { phone: string | null; email?: string | null },
              ) => (email ? row.email : row.phone) ?? "-",
            },
            { title: "Result", dataIndex: "status" },
            {
              title: "Delivery",
              dataIndex: "delivery_status",
              render: (v: string | null) => v ?? "-",
            },
            ...(email
              ? []
              : [
                  {
                    title: "Charged",
                    dataIndex: "charged_poisha",
                    align: "right" as const,
                    render: (v: number) => (v ? formatPoisha(v) : "-"),
                  },
                ]),
          ]}
        />
      </Card>
    </>
  );
}
