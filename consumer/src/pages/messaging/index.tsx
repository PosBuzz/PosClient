import { useQuery } from "@tanstack/react-query";
import { Button, Card, Statistic, Table, Tag } from "antd";
import { useState } from "react";
import { smsApi } from "../../api/sms-api";
import LowBalanceBanner from "../../components/LowBalanceBanner";
import PageTitle from "../../components/PageTitle";
import { Permissions } from "../../constants/permissions";
import { queryKeys, queryStaleTimeMap } from "../../constants/queryKeys";
import { useAuthStore } from "../../stores/authStore";
import { getErrorMessage } from "../../utils/api-error";
import { setPageTitle } from "../../utils/setPageTitle";
import { formatPoisha, formatPoishaSigned } from "../../utils/sms-money";
import type {
  SmsLedgerEntry,
  SmsRoute,
  SmsRoutePrice,
} from "../../types/sms.types";

const ROUTE_LABELS: Record<SmsRoute, string> = {
  MASKED_TRANSACTIONAL: "Brand name, transactional",
  MASKED_PROMOTIONAL: "Brand name, promotional",
  NONMASKED_TRANSACTIONAL: "Number, transactional",
  NONMASKED_PROMOTIONAL: "Number, promotional",
};

/** Messaging → Credit: balance, the price per SMS part and (with messaging.billing) the credit history. */
export default function MessagingCredit() {
  const canBill = useAuthStore((s) =>
    s.user?.permissions?.includes(Permissions.messaging_billing),
  );
  const balance = useQuery({
    queryKey: [queryKeys.smsBalance],
    queryFn: smsApi.balance,
    staleTime: queryStaleTimeMap[queryKeys.smsBalance],
  });
  const prices = useQuery({
    queryKey: [queryKeys.smsPrices],
    queryFn: smsApi.prices,
    staleTime: queryStaleTimeMap[queryKeys.smsPrices],
  });
  // This month so far, by Dhaka day (UTC+6), whatever the browser's time zone
  const today = new Date(Date.now() + 6 * 3600 * 1000)
    .toISOString()
    .slice(0, 10);
  const usage = useQuery({
    queryKey: [queryKeys.smsStats, today.slice(0, 7)],
    queryFn: () => smsApi.stats(`${today.slice(0, 7)}-01`, today),
    staleTime: queryStaleTimeMap[queryKeys.smsStats],
  });
  const usageByRoute = Object.values(
    (usage.data ?? []).reduce<
      Record<
        string,
        { route: SmsRoute; messages: number; chargedPoisha: number }
      >
    >((acc, row) => {
      const entry = (acc[row.route] ??= {
        route: row.route,
        messages: 0,
        chargedPoisha: 0,
      });
      entry.messages += row.messages;
      entry.chargedPoisha += row.chargedPoisha;
      return acc;
    }, {}),
  );
  const [extra, setExtra] = useState<SmsLedgerEntry[]>([]);
  const [cursor, setCursor] = useState<string | null | undefined>(undefined);
  const statement = useQuery({
    queryKey: [queryKeys.smsStatement],
    queryFn: () => smsApi.statement(),
    enabled: !!canBill,
    staleTime: queryStaleTimeMap[queryKeys.smsStatement],
  });
  const next = cursor === undefined ? statement.data?.nextBefore : cursor;
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState<string | null>(null);
  const loadMore = async () => {
    if (!next) return;
    setLoadingMore(true);
    setMoreError(null);
    try {
      const page = await smsApi.statement(next);
      setExtra((rows) => [...rows, ...page.entries]);
      setCursor(page.nextBefore);
    } catch (error) {
      setMoreError(getErrorMessage(error, "Could not load more history."));
    } finally {
      setLoadingMore(false);
    }
  };

  return (
    <>
      {setPageTitle("SMS credit")}
      <PageTitle
        title="SMS credit"
        breadcrumbs={[
          { title: "Dashboard", href: "/" },
          { title: "SMS credit" },
        ]}
      />
      <LowBalanceBanner />
      <Card title="Balance" className="mb-4!" loading={balance.isLoading}>
        {balance.isError ? (
          <span role="alert">
            {getErrorMessage(balance.error, "Could not load the balance.")}
          </span>
        ) : (
          <div className="flex flex-wrap gap-8">
            <Statistic
              title="Available"
              value={formatPoisha(balance.data?.balancePoisha)}
            />
            <Statistic
              title="Held for messages being sent"
              value={formatPoisha(balance.data?.reservedPoisha)}
            />
            <Statistic
              title="Low-balance alert below"
              value={formatPoisha(balance.data?.lowBalanceThresholdPoisha)}
            />
          </div>
        )}
        <p className="mt-4 mb-0">
          Sending stops when the balance reaches zero. A message that was
          accepted by the operator but not delivered (phone off) is still
          charged.
        </p>
      </Card>
      <Card title="This month" className="mb-4!">
        <Table<(typeof usageByRoute)[number]>
          size="small"
          rowKey="route"
          loading={usage.isLoading}
          pagination={false}
          dataSource={usageByRoute}
          locale={{ emptyText: "No messages this month" }}
          columns={[
            {
              title: "Route",
              dataIndex: "route",
              render: (route: SmsRoute) => ROUTE_LABELS[route] ?? route,
            },
            { title: "Messages", dataIndex: "messages", align: "right" },
            {
              title: "Charged",
              dataIndex: "chargedPoisha",
              align: "right",
              render: (v: number) => formatPoisha(v),
            },
          ]}
        />
      </Card>
      <Card title="Price per SMS part" className="mb-4!">
        <Table<SmsRoutePrice>
          size="small"
          rowKey="route"
          loading={prices.isLoading}
          pagination={false}
          dataSource={prices.data ?? []}
          columns={[
            {
              title: "Route",
              dataIndex: "route",
              render: (route: SmsRoute) => ROUTE_LABELS[route] ?? route,
            },
            {
              title: "Price",
              dataIndex: "unitPoisha",
              align: "right",
              render: (v: number) => formatPoisha(v),
            },
            {
              title: "",
              dataIndex: "overridden",
              render: (v: boolean) => (v ? <Tag>Special price</Tag> : null),
            },
          ]}
        />
      </Card>
      {canBill ? (
        <Card title="Credit history">
          {statement.isError ? (
            <span role="alert">
              {getErrorMessage(statement.error, "Could not load the history.")}
            </span>
          ) : (
            <Table<SmsLedgerEntry>
              size="small"
              rowKey="id"
              loading={statement.isLoading}
              pagination={false}
              scroll={{ x: true }}
              dataSource={[...(statement.data?.entries ?? []), ...extra]}
              columns={[
                {
                  title: "Date",
                  dataIndex: "createdAt",
                  render: (v: string) => new Date(v).toLocaleString(),
                },
                { title: "Type", dataIndex: "kind" },
                {
                  title: "Change",
                  dataIndex: "deltaPoisha",
                  align: "right",
                  render: (v: number) => formatPoishaSigned(v),
                },
                {
                  title: "Balance after",
                  dataIndex: "balanceAfterPoisha",
                  align: "right",
                  render: (v: number) => formatPoisha(v),
                },
                {
                  title: "Note",
                  dataIndex: "note",
                  render: (v: string | null) => v ?? "",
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
      ) : null}
    </>
  );
}
