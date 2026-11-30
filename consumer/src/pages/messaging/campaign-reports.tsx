import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button, Card, Form, Input, InputNumber, Space, Statistic } from "antd";
import { useEffect, useState } from "react";
import { campaignsApi } from "../../api/campaigns-api";
import PageTitle from "../../components/PageTitle";
import { Permissions } from "../../constants/permissions";
import { queryKeys, queryStaleTimeMap } from "../../constants/queryKeys";
import { useCan } from "../../hooks/useCan";
import { useMessageStore } from "../../stores/messageStore";
import { getErrorMessage } from "../../utils/api-error";
import { setPageTitle } from "../../utils/setPageTitle";
import { formatPoisha } from "../../utils/sms-money";
import { fromTime, toTime } from "./campaign-edit";

/** Messaging → Campaign results and rules: the last 30 days, and the shop's own campaign rules. */
export default function CampaignReports() {
  const queryClient = useQueryClient();
  const { messageApi } = useMessageStore();
  const canEdit = useCan(Permissions.campaigns_create);
  const summary = useQuery({
    queryKey: [queryKeys.campaignSummary],
    queryFn: campaignsApi.summary,
    staleTime: queryStaleTimeMap[queryKeys.campaignSummary],
  });
  const settings = useQuery({
    queryKey: [queryKeys.campaignSettings],
    queryFn: campaignsApi.settings,
    staleTime: queryStaleTimeMap[queryKeys.campaignSettings],
  });
  const [days, setDays] = useState<number | null>(7);
  const [auto, setAuto] = useState("10:00");
  const [quietFrom, setQuietFrom] = useState("");
  const [quietTo, setQuietTo] = useState("");
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const s = settings.data;
    if (!s) return;
    setDays(s.attribution_days);
    setAuto(toTime(s.automation_minute));
    setQuietFrom(toTime(s.quiet_start_minute));
    setQuietTo(toTime(s.quiet_end_minute));
  }, [settings.data]);
  const save = useMutation({
    mutationFn: () =>
      campaignsApi.updateSettings({
        attribution_days: days ?? 7,
        automation_minute: fromTime(auto) ?? 600,
        quiet_start_minute: quietFrom && quietTo ? fromTime(quietFrom) : null,
        quiet_end_minute: quietFrom && quietTo ? fromTime(quietTo) : null,
      }),
    onSuccess: () => {
      setError(null);
      queryClient.invalidateQueries({ queryKey: [queryKeys.campaignSettings] });
      messageApi?.success("Settings saved");
    },
    onError: (e) =>
      setError(getErrorMessage(e, "Could not save the settings.")),
  });
  const s = summary.data;

  return (
    <>
      {setPageTitle("Campaign results")}
      <PageTitle
        title="Campaign results"
        breadcrumbs={[
          { title: "Dashboard", href: "/" },
          { title: "Campaign results" },
        ]}
      />
      <Card title="Last 30 days" className="mb-4">
        {summary.isError ? (
          <p role="alert">
            {getErrorMessage(summary.error, "Could not load the results.")}
          </p>
        ) : s ? (
          <Space size="large" wrap>
            <Statistic title="Messages" value={s.messages} />
            <Statistic title="Delivered" value={s.delivered} />
            <Statistic title="Cost" value={formatPoisha(s.cost_poisha)} />
            <Statistic title="Link clicks" value={s.clicks} />
            <Statistic title="Codes used" value={s.codes_redeemed} />
          </Space>
        ) : null}
      </Card>
      <Card title="Rules">
        <Form layout="vertical" onFinish={() => save.mutate()}>
          <Form.Item label="Count a sale for a campaign when the customer buys within this many days of a click or code">
            <InputNumber
              aria-label="Attribution days"
              min={1}
              max={90}
              value={days}
              disabled={!canEdit}
              onChange={setDays}
            />
          </Form.Item>
          <Form.Item label="Run daily automations (birthday, days since a purchase) at, Dhaka time">
            <Input
              type="time"
              aria-label="Automation time"
              value={auto}
              disabled={!canEdit}
              onChange={(e) => setAuto(e.target.value)}
              style={{ width: 160 }}
            />
          </Form.Item>
          <Space wrap>
            <label className="flex flex-col gap-1">
              <span>Quiet hours from (optional)</span>
              <Input
                type="time"
                aria-label="Quiet from"
                value={quietFrom}
                disabled={!canEdit}
                onChange={(e) => setQuietFrom(e.target.value)}
              />
            </label>
            <label className="flex flex-col gap-1">
              <span>until</span>
              <Input
                type="time"
                aria-label="Quiet until"
                value={quietTo}
                disabled={!canEdit}
                onChange={(e) => setQuietTo(e.target.value)}
              />
            </label>
          </Space>
          <p className="mt-2">
            Promotional automation messages wait until the quiet hours end.
          </p>
          {error ? <p role="alert">{error}</p> : null}
          {canEdit ? (
            <Button type="primary" htmlType="submit" loading={save.isPending}>
              Save
            </Button>
          ) : null}
        </Form>
      </Card>
    </>
  );
}
