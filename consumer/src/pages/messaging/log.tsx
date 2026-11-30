import { useQuery } from "@tanstack/react-query";
import { Button, Card, Input, Select, Space, Table, Tag } from "antd";
import { useState } from "react";
import { smsApi } from "../../api/sms-api";
import LowBalanceBanner from "../../components/LowBalanceBanner";
import PageTitle from "../../components/PageTitle";
import { queryKeys, queryStaleTimeMap } from "../../constants/queryKeys";
import { getErrorMessage } from "../../utils/api-error";
import { setPageTitle } from "../../utils/setPageTitle";
import { formatPoisha } from "../../utils/sms-money";
import type {
  SmsDeliveryStatus,
  SmsMessage,
  SmsMessageFilter,
  SmsMessageStatus,
} from "../../types/sms.types";

const STATUS_OPTIONS: { value: SmsMessageStatus; label: string }[] = [
  { value: "QUEUED", label: "Queued" },
  { value: "SENT", label: "Sent" },
  { value: "REJECTED", label: "Rejected (refunded)" },
  { value: "FAILED", label: "Failed" },
  { value: "NO_BALANCE", label: "Not sent: no balance" },
  { value: "BLOCKED", label: "Not sent: paused" },
  { value: "OPTED_OUT", label: "Not sent: opted out" },
  { value: "CAPPED", label: "Not sent: weekly limit" },
  { value: "FLAGGED", label: "Held for review" },
];
const DELIVERY_OPTIONS: { value: SmsDeliveryStatus; label: string }[] = [
  { value: "DELIVERED", label: "Delivered" },
  { value: "UNDELIVERED", label: "Sent, not delivered (charged)" },
  { value: "UNKNOWN", label: "Delivery unknown" },
];

const colourFor = (m: SmsMessage) =>
  m.deliveryStatus === "DELIVERED"
    ? "green"
    : m.status === "NO_BALANCE" || m.status === "FAILED"
      ? "red"
      : m.deliveryStatus === "UNDELIVERED" || m.status === "REJECTED"
        ? "orange"
        : "default";

/** Messaging → Message log: search by number, status, delivery, type and date. */
export default function MessageLog() {
  const [to, setTo] = useState("");
  const [filter, setFilter] = useState<SmsMessageFilter>({});
  const query = useQuery({
    queryKey: [queryKeys.smsMessages, filter],
    queryFn: () => smsApi.messages(filter),
    staleTime: queryStaleTimeMap[queryKeys.smsMessages],
  });
  const [extra, setExtra] = useState<SmsMessage[]>([]);
  const [cursor, setCursor] = useState<string | null | undefined>(undefined);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState<string | null>(null);

  const apply = (change: SmsMessageFilter) => {
    setExtra([]);
    setCursor(undefined);
    setFilter((f) => ({ ...f, ...change }));
  };
  const next = cursor === undefined ? query.data?.nextBefore : cursor;
  const loadMore = async () => {
    if (!next) return;
    setLoadingMore(true);
    setMoreError(null);
    try {
      const page = await smsApi.messages(filter, next);
      setExtra((rows) => [...rows, ...page.messages]);
      setCursor(page.nextBefore);
    } catch (error) {
      setMoreError(getErrorMessage(error, "Could not load more messages."));
    } finally {
      setLoadingMore(false);
    }
  };

  return (
    <>
      {setPageTitle("Message log")}
      <PageTitle
        title="Message log"
        breadcrumbs={[
          { title: "Dashboard", href: "/" },
          { title: "Message log" },
        ]}
      />
      <LowBalanceBanner />
      <Card>
        <Space wrap className="mb-4">
          <Input.Search
            allowClear
            aria-label="Search by number"
            placeholder="Phone number"
            value={to}
            onChange={(e) => {
              setTo(e.target.value);
              if (!e.target.value) apply({ to: undefined });
            }}
            onSearch={(value) => apply({ to: value.trim() || undefined })}
            style={{ width: 220 }}
          />
          <Select
            allowClear
            aria-label="Status"
            placeholder="Status"
            options={STATUS_OPTIONS}
            style={{ width: 200 }}
            onChange={(status) => apply({ status })}
          />
          <Select
            allowClear
            aria-label="Delivery"
            placeholder="Delivery"
            options={DELIVERY_OPTIONS}
            style={{ width: 240 }}
            onChange={(delivery) => apply({ delivery })}
          />
          <Select
            allowClear
            aria-label="Type"
            placeholder="Type"
            options={[
              { value: "T", label: "Transactional" },
              { value: "P", label: "Promotional" },
            ]}
            style={{ width: 160 }}
            onChange={(type) => apply({ type })}
          />
          <Input
            type="date"
            aria-label="From date"
            onChange={(e) => apply({ from: e.target.value || undefined })}
          />
          <Input
            type="date"
            aria-label="Until date"
            onChange={(e) => apply({ until: e.target.value || undefined })}
          />
        </Space>
        {query.isError ? (
          <p role="alert">
            {getErrorMessage(query.error, "Could not load the messages.")}
          </p>
        ) : (
          <Table<SmsMessage>
            size="small"
            rowKey="id"
            loading={query.isLoading}
            pagination={false}
            scroll={{ x: true }}
            dataSource={[...(query.data?.messages ?? []), ...extra]}
            locale={{ emptyText: "No messages yet" }}
            columns={[
              {
                title: "Date",
                dataIndex: "createdAt",
                render: (v: string) => new Date(v).toLocaleString(),
              },
              { title: "To", dataIndex: "to" },
              { title: "Message", dataIndex: "body", ellipsis: true },
              {
                title: "Status",
                dataIndex: "label",
                render: (label: string, m) => (
                  <Tag color={colourFor(m)}>{label}</Tag>
                ),
              },
              { title: "Parts", dataIndex: "segments", align: "right" },
              {
                title: "Charged",
                dataIndex: "chargedPoisha",
                align: "right",
                render: (v: number | null) => (v ? formatPoisha(v) : "-"),
              },
            ]}
          />
        )}
        {moreError ? <p role="alert">{moreError}</p> : null}
        {next ? (
          <Button className="mt-3" loading={loadingMore} onClick={loadMore}>
            Load more
          </Button>
        ) : null}
      </Card>
    </>
  );
}
