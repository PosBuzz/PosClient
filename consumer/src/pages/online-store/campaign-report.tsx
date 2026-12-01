import { useQuery } from "@tanstack/react-query";
import {
  Alert,
  Card,
  Col,
  DatePicker,
  Row,
  Segmented,
  Space,
  Statistic,
  Table,
  Typography,
} from "antd";
import dayjs, { type Dayjs } from "dayjs";
import { useState } from "react";
import { storeApi } from "../../api/store-api";
import { queryKeys, queryStaleTimeMap } from "../../constants/queryKeys";
import type {
  CampaignGrouping,
  CampaignReportRow,
} from "../../types/store.types";
import { getErrorMessage } from "../../utils/api-error";
import { formatCurrency } from "../../utils/formatters";

export const DIRECT_LABEL = "Direct or unknown";

const PRESETS: { label: string; value: [Dayjs, Dayjs] }[] = [
  { label: "Last 7 days", value: [dayjs().subtract(6, "day"), dayjs()] },
  { label: "Last 30 days", value: [dayjs().subtract(29, "day"), dayjs()] },
  { label: "This month", value: [dayjs().startOf("month"), dayjs()] },
];

/** Website orders by the campaign or source that brought the customer (PLAN 27.6) */
export default function CampaignReportTab() {
  const [range, setRange] = useState<[Dayjs, Dayjs]>(() => [
    dayjs().subtract(29, "day"),
    dayjs(),
  ]);
  const [groupBy, setGroupBy] = useState<CampaignGrouping>("campaign");
  const from = range[0].format("YYYY-MM-DD");
  const to = range[1].format("YYYY-MM-DD");
  const query = useQuery({
    queryKey: [queryKeys.storeCampaignReport, from, to, groupBy],
    queryFn: () => storeApi.campaignReport({ from, to, group_by: groupBy }),
    staleTime: queryStaleTimeMap[queryKeys.storeCampaignReport],
  });
  const data = query.data;
  const money = (value: string) => formatCurrency(value);
  const right = { align: "right" as const };

  const columns = [
    {
      title: "Source",
      key: "source",
      fixed: "left" as const,
      render: (_: unknown, row: CampaignReportRow) => (
        <div style={{ minWidth: 110 }}>
          <strong>{row.source ?? DIRECT_LABEL}</strong>
          {row.medium ? (
            <div className="text-gray-500">{row.medium}</div>
          ) : null}
        </div>
      ),
    },
    ...(groupBy === "campaign"
      ? [
          {
            title: "Campaign",
            dataIndex: "campaign",
            render: (value: string | null) => value ?? "No campaign name",
          },
        ]
      : []),
    { title: "Orders", dataIndex: "orders", ...right },
    { title: "Cancelled orders", dataIndex: "cancelled_orders", ...right },
    { title: "Sales", dataIndex: "sales", render: money, ...right },
    { title: "Cancelled", dataIndex: "cancelled", render: money, ...right },
    { title: "Returned", dataIndex: "returned", render: money, ...right },
    { title: "Net sales", dataIndex: "net_sales", render: money, ...right },
    { title: "Product cost", dataIndex: "cost", render: money, ...right },
    { title: "Profit", dataIndex: "profit", render: money, ...right },
  ];

  return (
    <Space direction="vertical" size="middle" style={{ width: "100%" }}>
      <Space wrap>
        <DatePicker.RangePicker
          aria-label="Report period"
          allowClear={false}
          presets={PRESETS}
          value={range}
          onChange={(next) => {
            if (next?.[0] && next[1]) setRange([next[0], next[1]]);
          }}
        />
        <Segmented
          aria-label="Group by"
          value={groupBy}
          onChange={(value) => setGroupBy(value as CampaignGrouping)}
          options={[
            { label: "By campaign", value: "campaign" },
            { label: "By source", value: "source" },
          ]}
        />
      </Space>
      {query.isError ? (
        <Alert
          type="error"
          message={getErrorMessage(
            query.error,
            "The report could not be loaded.",
          )}
        />
      ) : null}
      <Row gutter={[12, 12]}>
        {[
          { title: "Orders", value: data?.totals.orders ?? "-" },
          {
            title: "Net sales",
            value: data ? money(data.totals.net_sales) : "-",
          },
          {
            title: "Product cost",
            value: data ? money(data.totals.cost) : "-",
          },
          { title: "Profit", value: data ? money(data.totals.profit) : "-" },
        ].map((stat) => (
          <Col key={stat.title} xs={12} md={6}>
            <Card size="small">
              <Statistic
                title={stat.title}
                value={stat.value}
                valueStyle={{ fontSize: 20 }}
              />
            </Card>
          </Col>
        ))}
      </Row>
      {data && data.totals.units_without_cost > 0 ? (
        <Alert
          type="warning"
          showIcon
          message={`${data.totals.units_without_cost} sold item(s) have no purchase price on record, so profit may look higher than it is.`}
        />
      ) : null}
      <Table
        size="small"
        loading={query.isLoading}
        rowKey={(row) => `${row.source ?? ""}|${row.campaign ?? ""}`}
        columns={columns}
        dataSource={data?.rows ?? []}
        pagination={{ pageSize: 20, hideOnSinglePage: true }}
        scroll={{ x: "max-content" }}
        locale={{ emptyText: "No confirmed website orders in this period." }}
      />
      <Typography.Paragraph type="secondary" className="mb-0!">
        Only website orders are shown. As in your other reports, an order counts
        on the day it is confirmed; cancellations and returns come off on their
        own day. Sales include delivery charges. Profit is the goods sold minus
        what they cost you, before delivery charges, courier fees, ad spend and
        other expenses.
      </Typography.Paragraph>
      <Typography.Paragraph type="secondary" className="mb-0!">
        To see a campaign here, add labels to the links you advertise, for
        example{" "}
        <Typography.Text code className="break-all">
          ?utm_source=facebook&utm_medium=paid&utm_campaign=eid-sale
        </Typography.Text>
      </Typography.Paragraph>
    </Space>
  );
}
