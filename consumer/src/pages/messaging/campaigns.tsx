import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button, Card, Popconfirm, Select, Space, Table, Tag } from "antd";
import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { campaignsApi } from "../../api/campaigns-api";
import PageTitle from "../../components/PageTitle";
import { Permissions } from "../../constants/permissions";
import { queryKeys, queryStaleTimeMap } from "../../constants/queryKeys";
import { PlanFeatures } from "../../constants/planFeatures";
import { usePlanFeatures } from "../../hooks/usePlanFeatures";
import EmailAllowanceUsage from "./EmailAllowanceUsage";
import { useCan } from "../../hooks/useCan";
import { useMessageStore } from "../../stores/messageStore";
import type {
  Campaign,
  CampaignKind,
  CampaignStatus,
} from "../../types/campaigns.types";
import { getErrorMessage } from "../../utils/api-error";
import { setPageTitle } from "../../utils/setPageTitle";

export const STATUS_LABEL: Record<CampaignStatus, string> = {
  DRAFT: "Draft",
  SCHEDULED: "Scheduled",
  RUNNING: "Sending",
  PAUSED: "Paused",
  COMPLETED: "Done",
  CANCELLED: "Cancelled",
};
const STATUS_COLOUR: Record<CampaignStatus, string> = {
  DRAFT: "default",
  SCHEDULED: "blue",
  RUNNING: "processing",
  PAUSED: "orange",
  COMPLETED: "green",
  CANCELLED: "red",
};
export const KIND_LABEL: Record<CampaignKind, string> = {
  ONE_TIME: "One time",
  PERIOD: "Daily in a period",
  RECURRING: "Repeating",
};

type Action = "send" | "pause" | "resume" | "cancel";
const DONE: Record<Action, string> = {
  send: "Campaign started",
  pause: "Campaign paused",
  resume: "Campaign resumed",
  cancel: "Campaign cancelled",
};

/** Messaging → Campaigns: every campaign with its state and what it can do next. */
export default function Campaigns() {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { messageApi } = useMessageStore();
  const canCreate = useCan(Permissions.campaigns_create);
  const canSendSms = useCan(Permissions.campaigns_send);
  const canSendEmail = useCan(Permissions.campaigns_send_email);
  const { hasFeature } = usePlanFeatures();
  const emailPlan = hasFeature(PlanFeatures.messagingEmail);
  // Sending needs the permission of the campaign's channel (D-112)
  const canSendFor = (c: Campaign) =>
    c.channel === "EMAIL" ? canSendEmail : canSendSms;
  const [status, setStatus] = useState<string | undefined>();
  const list = useQuery({
    queryKey: [queryKeys.campaigns],
    queryFn: campaignsApi.list,
    staleTime: queryStaleTimeMap[queryKeys.campaigns],
  });
  const act = useMutation({
    mutationFn: ({ id, action }: { id: number; action: Action }) =>
      campaignsApi.act(id, action),
    onSuccess: (_d, v) => {
      queryClient.invalidateQueries({ queryKey: [queryKeys.campaigns] });
      messageApi?.success(DONE[v.action]);
    },
    onError: (e) =>
      messageApi?.error(getErrorMessage(e, "That did not work. Try again.")),
  });
  const remove = useMutation({
    mutationFn: (id: number) => campaignsApi.remove(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: [queryKeys.campaigns] });
      messageApi?.success("Campaign deleted");
    },
    onError: (e) =>
      messageApi?.error(getErrorMessage(e, "Could not delete the campaign.")),
  });
  const rows = (list.data ?? []).filter((c) => !status || c.status === status);

  return (
    <>
      {setPageTitle("Campaigns")}
      <PageTitle
        title="Campaigns"
        breadcrumbs={[
          { title: "Dashboard", href: "/" },
          { title: "Campaigns" },
        ]}
        rightSection={
          canCreate ? (
            <Button
              type="primary"
              onClick={() => navigate("/messaging/campaigns/new")}
            >
              New campaign
            </Button>
          ) : undefined
        }
      />
      {emailPlan ? (
        <Card className="mb-4">
          <EmailAllowanceUsage />
        </Card>
      ) : null}
      <Card>
        <Space wrap className="mb-4">
          <Select
            allowClear
            aria-label="Status"
            placeholder="Status"
            style={{ width: 180 }}
            onChange={setStatus}
            options={Object.entries(STATUS_LABEL).map(([value, label]) => ({
              value,
              label,
            }))}
          />
        </Space>
        {list.isError ? (
          <p role="alert">
            {getErrorMessage(list.error, "Could not load the campaigns.")}
          </p>
        ) : (
          <Table<Campaign>
            size="small"
            rowKey="id"
            loading={list.isLoading}
            pagination={false}
            scroll={{ x: true }}
            dataSource={rows}
            locale={{ emptyText: "No campaigns yet" }}
            columns={[
              {
                title: "Name",
                dataIndex: "name",
                render: (name: string, c) => (
                  <Link to={`/messaging/campaigns/${c.id}`}>{name}</Link>
                ),
              },
              {
                title: "Channel",
                dataIndex: "channel",
                render: (channel: Campaign["channel"]) =>
                  channel === "EMAIL" ? "Email" : "SMS",
              },
              {
                title: "Type",
                dataIndex: "kind",
                render: (k: CampaignKind) => KIND_LABEL[k],
              },
              {
                title: "Status",
                dataIndex: "status",
                render: (s: CampaignStatus, c: Campaign) => (
                  <>
                    <Tag color={STATUS_COLOUR[s]}>{STATUS_LABEL[s]}</Tag>
                    {s === "PAUSED" && c.last_run?.error ? (
                      <div style={{ fontSize: 12, maxWidth: 320 }}>
                        {c.last_run.error}
                      </div>
                    ) : null}
                  </>
                ),
              },
              {
                title: "Next send",
                dataIndex: "next_run_at",
                render: (v: string | null) =>
                  v ? new Date(v).toLocaleString() : "-",
              },
              {
                title: "Last run",
                dataIndex: "last_run",
                render: (r: Campaign["last_run"]) =>
                  r
                    ? `${r.accepted} sent, ${r.skipped} held back${r.status === "STOPPED" ? " (stopped)" : ""}`
                    : "-",
              },
              {
                title: "",
                key: "actions",
                render: (_: unknown, c) => (
                  <Space wrap>
                    {canSendFor(c) && c.status === "DRAFT" ? (
                      <Button
                        type="link"
                        onClick={() => navigate(`/messaging/campaigns/${c.id}`)}
                      >
                        Review and send
                      </Button>
                    ) : null}
                    {canSendFor(c) &&
                    ["SCHEDULED", "RUNNING"].includes(c.status) ? (
                      <Button
                        type="link"
                        onClick={() =>
                          act.mutate({ id: c.id, action: "pause" })
                        }
                      >
                        Pause
                      </Button>
                    ) : null}
                    {canSendFor(c) && c.status === "PAUSED" ? (
                      <Button
                        type="link"
                        onClick={() =>
                          act.mutate({ id: c.id, action: "resume" })
                        }
                      >
                        Resume
                      </Button>
                    ) : null}
                    {canSendFor(c) &&
                    c.status !== "CANCELLED" &&
                    c.status !== "DRAFT" ? (
                      <Popconfirm
                        title="Cancel this campaign? Messages not yet sent are not sent and their credit is given back."
                        onConfirm={() =>
                          act.mutate({ id: c.id, action: "cancel" })
                        }
                      >
                        <Button type="link" danger>
                          Cancel
                        </Button>
                      </Popconfirm>
                    ) : null}
                    {canCreate &&
                    ["DRAFT", "CANCELLED", "COMPLETED"].includes(c.status) ? (
                      <Popconfirm
                        title="Delete this campaign?"
                        onConfirm={() => remove.mutate(c.id)}
                      >
                        <Button type="link" danger>
                          Delete
                        </Button>
                      </Popconfirm>
                    ) : null}
                  </Space>
                ),
              },
            ]}
          />
        )}
      </Card>
    </>
  );
}
