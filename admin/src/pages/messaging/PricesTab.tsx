import { useQuery } from "@tanstack/react-query";
import { Button, Card, Input, Space, Table, Tag } from "antd";
import { useState } from "react";
import { endpoints } from "../../api/endpoints";
import { deleteApi, get, put } from "../../api/http";
import { useMessageStore } from "../../stores/messageStore";
import ShopSelect from "./ShopSelect";
import { useAction } from "./useAction";
import { formatTaka, poishaToTakaText, takaToPoisha } from "./money";
import { ROUTE_LABELS, type RoutePrice, type ServiceFee } from "./types";

const KEY = "messaging-prices";

function PriceRow({ row, shopId }: { row: RoutePrice; shopId?: number }) {
  const { messageApi } = useMessageStore();
  const [price, setPrice] = useState(poishaToTakaText(row.pricePoisha));
  const [fee, setFee] = useState(poishaToTakaText(row.platformFeePoisha));
  const url =
    shopId === undefined
      ? endpoints.messagingPrice(row.route)
      : endpoints.messagingShopPrice(shopId, row.route);
  const save = useAction(
    (body: { price_poisha: number; platform_fee_poisha: number }) =>
      put(url, body),
    `${ROUTE_LABELS[row.route]} saved.`,
    [KEY],
  );
  const reset = useAction(
    () => deleteApi(url),
    `${ROUTE_LABELS[row.route]} back to the default price.`,
    [KEY],
  );
  return (
    <Space wrap>
      <Input
        aria-label={`${ROUTE_LABELS[row.route]} price (৳)`}
        style={{ width: 90 }}
        value={price}
        onChange={(e) => setPrice(e.target.value)}
      />
      <Input
        aria-label={`${ROUTE_LABELS[row.route]} platform fee (৳)`}
        style={{ width: 90 }}
        value={fee}
        onChange={(e) => setFee(e.target.value)}
      />
      <Button
        loading={save.isPending}
        aria-label={`Save ${ROUTE_LABELS[row.route]}`}
        onClick={() => {
          const p = takaToPoisha(price);
          const f = takaToPoisha(fee);
          if (p === null || f === null) {
            messageApi?.error(
              "Enter amounts in taka with at most two decimals.",
            );
            return;
          }
          save.mutate({ price_poisha: p, platform_fee_poisha: f });
        }}
      >
        Save
      </Button>
      {shopId !== undefined && row.overridden ? (
        <Button
          loading={reset.isPending}
          aria-label={`Reset ${ROUTE_LABELS[row.route]}`}
          onClick={() => reset.mutate(undefined)}
        >
          Use default
        </Button>
      ) : null}
    </Space>
  );
}

function PriceTable({ shopId }: { shopId?: number }) {
  const prices = useQuery<RoutePrice[]>({
    queryKey: [KEY, shopId ?? "default"],
    queryFn: () =>
      get(
        shopId === undefined
          ? endpoints.messagingPrices
          : endpoints.messagingShopPrices(shopId),
      ),
  });
  return (
    <Table<RoutePrice>
      size="small"
      rowKey="route"
      pagination={false}
      loading={prices.isLoading}
      dataSource={prices.data ?? []}
      scroll={{ x: true }}
      columns={[
        {
          title: "Route",
          dataIndex: "route",
          render: (r: RoutePrice["route"]) => ROUTE_LABELS[r],
        },
        {
          title: "Charged to the shop",
          dataIndex: "unitPoisha",
          render: (v: number, r) => (
            <>
              {formatTaka(v)} {r.overridden ? <Tag>special</Tag> : null}
            </>
          ),
        },
        {
          title: "Operator price and platform fee (৳)",
          render: (_: unknown, row) => (
            <PriceRow
              key={`${row.route}-${row.unitPoisha}`}
              row={row}
              shopId={shopId}
            />
          ),
        },
      ]}
    />
  );
}

function Fees() {
  const { messageApi } = useMessageStore();
  const fees = useQuery<ServiceFee[]>({
    queryKey: ["messaging-fees"],
    queryFn: () => get(endpoints.messagingFees),
  });
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const save = useAction(
    (v: { code: string; amount_poisha: number }) =>
      put(endpoints.messagingFee(v.code), { amount_poisha: v.amount_poisha }),
    "Fee saved.",
    ["messaging-fees"],
  );
  return (
    <Table<ServiceFee>
      size="small"
      rowKey="code"
      pagination={false}
      loading={fees.isLoading}
      dataSource={fees.data ?? []}
      columns={[
        { title: "Fee", dataIndex: "code" },
        {
          title: "Amount (৳)",
          render: (_: unknown, f) => (
            <Space>
              <Input
                aria-label={`${f.code} fee (৳)`}
                style={{ width: 100 }}
                value={drafts[f.code] ?? poishaToTakaText(f.amountPoisha)}
                onChange={(e) =>
                  setDrafts((d) => ({ ...d, [f.code]: e.target.value }))
                }
              />
              <Button
                aria-label={`Save ${f.code} fee`}
                onClick={() => {
                  const p = takaToPoisha(
                    drafts[f.code] ?? poishaToTakaText(f.amountPoisha),
                  );
                  if (p === null) {
                    messageApi?.error(
                      "Enter an amount in taka with at most two decimals.",
                    );
                    return;
                  }
                  save.mutate({ code: f.code, amount_poisha: p });
                }}
              >
                Save
              </Button>
            </Space>
          ),
        },
      ]}
    />
  );
}

/** The default price table, a shop's special prices, and the one-off service fees (the masking setup fee) */
export default function PricesTab() {
  const [shopId, setShopId] = useState<number | undefined>();
  return (
    <>
      <Card title="Default prices" className="mb-4!">
        <PriceTable />
      </Card>
      <Card title="Special prices for one shop" className="mb-4!">
        <div className="mb-3">
          <ShopSelect value={shopId} onChange={setShopId} />
        </div>
        {shopId !== undefined ? <PriceTable shopId={shopId} /> : null}
      </Card>
      <Card title="Service fees">
        <Fees />
      </Card>
    </>
  );
}
