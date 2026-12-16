import { ReloadOutlined } from "@ant-design/icons";
import { useQuery } from "@tanstack/react-query";
import {
  Alert,
  Button,
  Card,
  Collapse,
  Descriptions,
  Drawer,
  Input,
  Segmented,
  Space,
  Table,
  Tag,
  Typography,
} from "antd";
import dayjs from "dayjs";
import { useState } from "react";
import { endpoints } from "../../api/endpoints";
import { get } from "../../api/http";
import { formatTaka } from "./money";
import type { CapturedDetail, CapturedList, CapturedSummary } from "./types";

const PAGE_SIZE = 25;
const CAPTURED = "messaging-captured";
type ChannelFilter = "ALL" | "SMS" | "EMAIL";

const when = (iso: string) => dayjs(iso).format("DD MMM YYYY, HH:mm:ss");

function Detail({ id, onClose }: { id: string | null; onClose: () => void }) {
  const detail = useQuery<CapturedDetail>({
    queryKey: [CAPTURED, "one", id],
    queryFn: () => get(endpoints.messagingCapturedOne(id as string)),
    enabled: id !== null,
  });
  const m = detail.data;
  return (
    <Drawer
      open={id !== null}
      onClose={onClose}
      title={
        m
          ? `${m.channel === "SMS" ? "SMS" : "Email"} to ${m.recipient}`
          : "Message"
      }
      width="min(760px, 100vw)"
      loading={detail.isLoading}
    >
      {detail.isError ? (
        <Alert
          type="error"
          showIcon
          message="That message could not be opened."
        />
      ) : null}
      {m ? (
        <Space direction="vertical" size="middle" style={{ width: "100%" }}>
          <Descriptions size="small" column={1} bordered>
            <Descriptions.Item label="Kept at">
              {when(m.created_at)}
            </Descriptions.Item>
            <Descriptions.Item label="To">{m.recipient}</Descriptions.Item>
            <Descriptions.Item
              label={m.channel === "SMS" ? "Sender ID" : "From"}
            >
              {m.from_address ?? "-"}
            </Descriptions.Item>
            {m.channel === "EMAIL" ? (
              <>
                <Descriptions.Item label="Reply-To">
                  {m.reply_to ?? "-"}
                </Descriptions.Item>
                <Descriptions.Item label="Subject">
                  {m.subject ?? "-"}
                </Descriptions.Item>
                <Descriptions.Item label="Kind">
                  {m.kind ?? "-"} ({m.stream ?? "transactional"})
                </Descriptions.Item>
              </>
            ) : (
              <>
                <Descriptions.Item label="Type">
                  {m.kind === "P" ? "Promotional" : "Transactional"}
                  {m.purpose ? ` (${m.purpose})` : ""}
                </Descriptions.Item>
                <Descriptions.Item label="Size">
                  {m.length} characters, {m.sms_segments}{" "}
                  {m.sms_segments === 1 ? "part" : "parts"} ({m.sms_encoding})
                </Descriptions.Item>
                <Descriptions.Item label="Charged to the shop">
                  {m.charged_poisha === null
                    ? "-"
                    : formatTaka(m.charged_poisha)}
                </Descriptions.Item>
              </>
            )}
            <Descriptions.Item label="Shop">
              {m.consumer_name ? `${m.consumer_name} (#${m.consumer_id})` : "-"}
            </Descriptions.Item>
          </Descriptions>

          {m.channel === "EMAIL" && m.body_html ? (
            <Card size="small" title="As the customer sees it">
              {/* No scripts, no links followed, no forms: the mail is shown, never run */}
              <iframe
                title="Email preview"
                sandbox=""
                srcDoc={m.body_html}
                style={{
                  width: "100%",
                  height: 420,
                  border: 0,
                  background: "#fff",
                }}
              />
            </Card>
          ) : null}

          <Card
            size="small"
            title={
              m.channel === "EMAIL"
                ? "Plain text version"
                : "Text of the message"
            }
          >
            <Typography.Paragraph
              style={{
                whiteSpace: "pre-wrap",
                overflowWrap: "anywhere",
                marginBottom: 0,
              }}
              data-testid="captured-text"
            >
              {m.body_text}
            </Typography.Paragraph>
          </Card>

          {m.channel === "EMAIL" && m.headers ? (
            <Collapse
              size="small"
              items={[
                {
                  key: "headers",
                  label: "Extra headers",
                  children: (
                    <Descriptions size="small" column={1}>
                      {Object.entries(m.headers).map(([name, value]) => (
                        <Descriptions.Item key={name} label={name}>
                          <span style={{ overflowWrap: "anywhere" }}>
                            {value}
                          </span>
                        </Descriptions.Item>
                      ))}
                    </Descriptions>
                  ),
                },
              ]}
            />
          ) : null}
        </Space>
      ) : null}
    </Drawer>
  );
}

/** Staging "Message preview" (D-140): the SMS and email the capture providers kept instead of sending, as production would send them */
export default function PreviewTab() {
  const [channel, setChannel] = useState<ChannelFilter>("ALL");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<string | null>(null);

  const query = new URLSearchParams({
    page: String(page),
    limit: String(PAGE_SIZE),
  });
  if (channel !== "ALL") query.set("channel", channel);
  if (search.trim()) query.set("q", search.trim());
  const list = useQuery<CapturedList>({
    queryKey: [CAPTURED, "list", channel, search, page],
    queryFn: () => get(`${endpoints.messagingCaptured}?${query.toString()}`),
  });
  const enabled = list.data?.enabled ?? true;

  return (
    <Card
      title="Message preview"
      extra={
        <Button
          icon={<ReloadOutlined />}
          onClick={() => void list.refetch()}
          loading={list.isFetching}
        >
          Refresh
        </Button>
      }
    >
      {list.isError ? (
        <Alert
          type="error"
          showIcon
          className="mb-4!"
          message="The messages could not be loaded."
        />
      ) : null}
      {list.data && !enabled ? (
        <Alert
          type="info"
          showIcon
          message="Capture is off"
          description="Nothing is kept here, because this server does not capture messages. Message preview works on the staging server, where SMS and email are captured instead of sent."
        />
      ) : (
        <>
          <Alert
            type="info"
            showIcon
            className="mb-4!"
            message="Nothing here was sent"
            description={`These are the SMS and email this staging server would have sent. Shops are charged and told "delivered" the way production would. Kept for ${list.data?.retention_days ?? 30} days.`}
          />
          <Space wrap className="mb-4!" style={{ width: "100%" }}>
            <Segmented<ChannelFilter>
              aria-label="Channel"
              value={channel}
              options={[
                { label: "All", value: "ALL" },
                { label: "SMS", value: "SMS" },
                { label: "Email", value: "EMAIL" },
              ]}
              onChange={(value) => {
                setChannel(value);
                setPage(1);
              }}
            />
            <Input.Search
              allowClear
              aria-label="Search messages"
              placeholder="Search the address, number, subject or text"
              style={{ width: 340, maxWidth: "100%" }}
              onSearch={(value) => {
                setSearch(value);
                setPage(1);
              }}
            />
          </Space>
          <Table<CapturedSummary>
            size="small"
            rowKey="id"
            loading={list.isLoading}
            dataSource={list.data?.items ?? []}
            scroll={{ x: 1060 }}
            locale={{ emptyText: "No message has been captured yet" }}
            pagination={{
              current: page,
              pageSize: PAGE_SIZE,
              total: list.data?.total ?? 0,
              showSizeChanger: false,
              onChange: setPage,
            }}
            columns={[
              {
                title: "Time",
                dataIndex: "created_at",
                width: 170,
                render: (iso: string) => (
                  <span style={{ whiteSpace: "nowrap" }}>{when(iso)}</span>
                ),
              },
              {
                title: "Channel",
                dataIndex: "channel",
                width: 90,
                render: (c: CapturedSummary["channel"]) => (
                  <Tag color={c === "SMS" ? "blue" : "purple"}>
                    {c === "SMS" ? "SMS" : "Email"}
                  </Tag>
                ),
              },
              {
                title: "To",
                dataIndex: "recipient",
                width: 190,
                render: (to: string) => (
                  <span style={{ overflowWrap: "anywhere" }}>{to}</span>
                ),
              },
              {
                title: "Shop",
                render: (_: unknown, m) => m.consumer_name ?? "-",
              },
              {
                title: "Kind",
                render: (_: unknown, m) => m.purpose ?? m.kind ?? "-",
              },
              {
                title: "Message",
                width: 300,
                render: (_: unknown, m) => (
                  <span style={{ overflowWrap: "anywhere" }}>
                    {m.subject ? <strong>{m.subject}. </strong> : null}
                    {m.preview}
                  </span>
                ),
              },
              {
                title: "Charged",
                width: 80,
                render: (_: unknown, m) =>
                  m.charged_poisha === null
                    ? "-"
                    : formatTaka(m.charged_poisha),
              },
              {
                title: "",
                render: (_: unknown, m) => (
                  <Button
                    size="small"
                    aria-label={`Open message ${m.id}`}
                    onClick={() => setOpen(m.id)}
                  >
                    Open
                  </Button>
                ),
              },
            ]}
          />
        </>
      )}
      <Detail id={open} onClose={() => setOpen(null)} />
    </Card>
  );
}
