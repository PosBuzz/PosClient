import { useQuery } from "@tanstack/react-query";
import {
  Alert,
  Button,
  Card,
  Form,
  Input,
  Radio,
  Statistic,
  Table,
  Tag,
} from "antd";
import { useRef, useState } from "react";
import { endpoints } from "../../api/endpoints";
import { get, post } from "../../api/http";
import { useMessageStore } from "../../stores/messageStore";
import ShopSelect from "./ShopSelect";
import { useAction } from "./useAction";
import { formatTaka, newIdempotencyKey, takaToPoisha } from "./money";
import type {
  AuditRow,
  Balance,
  CreditResult,
  Statement,
  StatementEntry,
} from "./types";

function ShopCredit({ shopId }: { shopId: number }) {
  const { messageApi } = useMessageStore();
  const [form] = Form.useForm();
  // One key per form fill: a double click or a retry credits once
  const key = useRef(newIdempotencyKey());
  const balance = useQuery<Balance>({
    queryKey: ["messaging-balance", shopId],
    queryFn: () => get(endpoints.messagingBalance(shopId)),
  });
  const statement = useQuery<Statement>({
    queryKey: ["messaging-statement", shopId],
    queryFn: () => get(endpoints.messagingStatement(shopId)),
  });
  const audit = useQuery<AuditRow[]>({
    queryKey: ["messaging-audit", shopId],
    queryFn: () => get(`${endpoints.messagingAudit}?consumerId=${shopId}`),
  });
  const credit = useAction(
    (body: object) => post(endpoints.messagingCredits(shopId), body),
    (r: CreditResult) =>
      r.replayed
        ? "That was already credited. Nothing changed."
        : `Done. New balance ${formatTaka(r.entry.balanceAfterPoisha)}.`,
    ["messaging-balance", "messaging-statement", "messaging-audit"],
  );
  return (
    <>
      <Card title="Balance" className="mb-4!" loading={balance.isLoading}>
        <Statistic
          title={balance.data?.low ? "Available (low)" : "Available"}
          value={formatTaka(balance.data?.balancePoisha ?? 0)}
        />
      </Card>
      <Card title="Top up or adjust" className="mb-4!">
        <Form
          form={form}
          layout="vertical"
          initialValues={{ kind: "TOPUP" }}
          onFinish={(v: {
            kind: "TOPUP" | "ADJUSTMENT";
            amount: string;
            reference?: string;
            note?: string;
          }) => {
            const poisha = takaToPoisha(v.amount, {
              allowNegative: v.kind === "ADJUSTMENT",
            });
            if (poisha === null || poisha === 0) {
              messageApi?.error(
                "Enter the amount in taka, for example 500 or 12.50.",
              );
              return;
            }
            if (v.kind === "TOPUP" && !v.reference?.trim()) {
              messageApi?.error(
                "A top-up needs the payment reference (bank, bKash or invoice number).",
              );
              return;
            }
            credit.mutate(
              {
                kind: v.kind,
                amount_poisha: poisha,
                reference: v.reference?.trim() || undefined,
                note: v.note?.trim() || undefined,
                idempotency_key: key.current,
              },
              {
                onSuccess: () => {
                  key.current = newIdempotencyKey();
                  form.resetFields();
                },
              },
            );
          }}
        >
          <Form.Item name="kind" label="Type">
            <Radio.Group>
              <Radio value="TOPUP">Top-up (after payment)</Radio>
              <Radio value="ADJUSTMENT">Adjustment (may be negative)</Radio>
            </Radio.Group>
          </Form.Item>
          <Form.Item
            name="amount"
            label="Amount (৳)"
            rules={[{ required: true, message: "Enter the amount" }]}
          >
            <Input aria-label="Amount (৳)" inputMode="decimal" />
          </Form.Item>
          <Form.Item name="reference" label="Payment reference">
            <Input aria-label="Payment reference" />
          </Form.Item>
          <Form.Item name="note" label="Note">
            <Input aria-label="Note" />
          </Form.Item>
          <Button type="primary" htmlType="submit" loading={credit.isPending}>
            Apply
          </Button>
        </Form>
      </Card>
      <Card title="Statement" className="mb-4!">
        <Table<StatementEntry>
          size="small"
          rowKey="id"
          pagination={false}
          loading={statement.isLoading}
          dataSource={statement.data?.entries ?? []}
          scroll={{ x: true }}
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
              render: (v: number) => formatTaka(v),
            },
            {
              title: "Balance after",
              dataIndex: "balanceAfterPoisha",
              align: "right",
              render: (v: number) => formatTaka(v),
            },
            {
              title: "Reference",
              dataIndex: "reference",
              render: (v: string | null) => v ?? "",
            },
            {
              title: "Note",
              dataIndex: "note",
              render: (v: string | null) => v ?? "",
            },
          ]}
        />
      </Card>
      <Card title="Who changed what">
        <Table<AuditRow>
          size="small"
          rowKey="id"
          pagination={false}
          loading={audit.isLoading}
          dataSource={audit.data ?? []}
          scroll={{ x: true }}
          columns={[
            {
              title: "Date",
              dataIndex: "created_at",
              render: (v: string) => new Date(v).toLocaleString(),
            },
            {
              title: "Action",
              dataIndex: "action",
              render: (v: string) => <Tag>{v}</Tag>,
            },
            { title: "Admin", dataIndex: "actor_admin_id" },
            {
              title: "Details",
              dataIndex: "details",
              render: (d: Record<string, unknown>) => JSON.stringify(d),
            },
          ]}
        />
      </Card>
    </>
  );
}

function FreeCredit() {
  const run = useAction(
    () => post(endpoints.messagingFreeCreditRun, {}),
    (r: unknown) => `Free credit run finished: ${JSON.stringify(r)}`,
    [],
  );
  return (
    <Card title="Monthly free credit">
      <p>
        Gives this month&apos;s free credit to every shop whose plan includes
        it. Running it twice is safe: a shop gets it once a month.
      </p>
      <Button loading={run.isPending} onClick={() => run.mutate(undefined)}>
        Run the free credit now
      </Button>
    </Card>
  );
}

/** Shop credit: balance, top-up or adjustment with its audit trail, statement; plus the monthly free-credit run */
export default function CreditTab() {
  const [shopId, setShopId] = useState<number | undefined>();
  return (
    <>
      <div className="mb-4">
        <ShopSelect value={shopId} onChange={setShopId} />
      </div>
      {shopId === undefined ? (
        <Alert
          type="info"
          message="Choose a shop to see and change its credit."
          className="mb-4!"
        />
      ) : (
        <ShopCredit key={shopId} shopId={shopId} />
      )}
      <FreeCredit />
    </>
  );
}
