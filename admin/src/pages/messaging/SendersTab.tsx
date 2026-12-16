import { useQuery } from "@tanstack/react-query";
import {
  Button,
  Card,
  Checkbox,
  Form,
  Input,
  Modal,
  Select,
  Space,
  Switch,
  Table,
  Tag,
} from "antd";
import { useState } from "react";
import { endpoints } from "../../api/endpoints";
import { deleteApi, get, patch, post } from "../../api/http";
import ShopSelect from "./ShopSelect";
import { useAction } from "./useAction";
import { formatTaka } from "./money";
import type {
  MaskingRequest,
  MaskingStatus,
  SenderId,
  ShopSender,
} from "./types";
import { MASKING_STATUSES } from "./types";

const SENDERS = "messaging-senders";
const SHOP_SENDERS = "messaging-shop-senders";
const MASKING = "messaging-masking";

function SenderList() {
  const senders = useQuery<SenderId[]>({
    queryKey: [SENDERS],
    queryFn: () => get(endpoints.messagingSenderIds),
  });
  const [form] = Form.useForm();
  const create = useAction(
    (b: { sender: string; masked: boolean; shared: boolean; note?: string }) =>
      post(endpoints.messagingSenderIds, b),
    "Sender ID added.",
    [SENDERS],
  );
  const toggle = useAction(
    (v: { id: number; active: boolean }) =>
      patch(endpoints.messagingSenderId(v.id), { active: v.active }),
    "Sender ID updated.",
    [SENDERS],
  );
  return (
    <Card title="Sender IDs on our operator account" className="mb-4!">
      <Form
        form={form}
        layout="inline"
        className="mb-4"
        initialValues={{ masked: false, shared: false }}
        onFinish={(v) =>
          create.mutate(
            {
              sender: v.sender.trim(),
              masked: v.masked,
              shared: v.shared,
              note: v.note?.trim() || undefined,
            },
            { onSuccess: () => form.resetFields() },
          )
        }
      >
        <Form.Item
          name="sender"
          rules={[{ required: true, message: "Enter the sender ID" }]}
        >
          <Input aria-label="New sender ID" placeholder="Sender ID" />
        </Form.Item>
        <Form.Item name="masked" valuePropName="checked">
          <Checkbox>Brand name (masked)</Checkbox>
        </Form.Item>
        <Form.Item name="shared" valuePropName="checked">
          <Checkbox>Shared by every shop</Checkbox>
        </Form.Item>
        <Form.Item name="note">
          <Input aria-label="Sender note" placeholder="Note" />
        </Form.Item>
        <Button htmlType="submit" loading={create.isPending}>
          Add
        </Button>
      </Form>
      <Table<SenderId>
        size="small"
        rowKey="id"
        pagination={false}
        loading={senders.isLoading}
        dataSource={senders.data ?? []}
        columns={[
          { title: "Sender", dataIndex: "sender" },
          {
            title: "Type",
            dataIndex: "masked",
            render: (m: boolean) => (m ? "Masked" : "Non-masked"),
          },
          {
            title: "Shared",
            dataIndex: "shared",
            render: (s: boolean) => (s ? <Tag>shared</Tag> : ""),
          },
          {
            title: "Active",
            dataIndex: "active",
            render: (a: boolean, s) => (
              <Switch
                aria-label={`Active ${s.sender}`}
                checked={a}
                onChange={(active) => toggle.mutate({ id: s.id, active })}
              />
            ),
          },
        ]}
      />
    </Card>
  );
}

function Assignment() {
  const [shopId, setShopId] = useState<number | undefined>();
  const [pick, setPick] = useState<number | undefined>();
  const [dt, setDt] = useState(false);
  const [dp, setDp] = useState(false);
  const all = useQuery<SenderId[]>({
    queryKey: [SENDERS],
    queryFn: () => get(endpoints.messagingSenderIds),
  });
  const mine = useQuery<ShopSender[]>({
    queryKey: [SHOP_SENDERS, shopId],
    queryFn: () => get(endpoints.messagingShopSenderIds(shopId!)),
    enabled: shopId !== undefined,
  });
  const assign = useAction(
    (b: {
      sender_id: number;
      default_transactional: boolean;
      default_promotional: boolean;
    }) => post(endpoints.messagingShopSenderIds(shopId!), b),
    "Sender ID assigned.",
    [SHOP_SENDERS],
  );
  const unassign = useAction(
    (senderId: number) =>
      deleteApi(endpoints.messagingShopSenderId(shopId!, senderId)),
    "Sender ID removed from the shop.",
    [SHOP_SENDERS],
  );
  return (
    <Card title="Assign to a shop" className="mb-4!">
      <Space wrap className="mb-3">
        <ShopSelect value={shopId} onChange={setShopId} />
        {shopId !== undefined ? (
          <>
            <Select
              aria-label="Sender to assign"
              placeholder="Sender ID"
              style={{ minWidth: 200 }}
              value={pick}
              onChange={setPick}
              options={(all.data ?? [])
                .filter((s) => s.active && !s.shared)
                .map((s) => ({ value: s.id, label: s.sender }))}
            />
            <Checkbox checked={dt} onChange={(e) => setDt(e.target.checked)}>
              Default for transactional
            </Checkbox>
            <Checkbox checked={dp} onChange={(e) => setDp(e.target.checked)}>
              Default for promotional
            </Checkbox>
            <Button
              disabled={pick === undefined}
              loading={assign.isPending}
              onClick={() =>
                assign.mutate({
                  sender_id: pick!,
                  default_transactional: dt,
                  default_promotional: dp,
                })
              }
            >
              Assign
            </Button>
          </>
        ) : null}
      </Space>
      {shopId !== undefined ? (
        <Table<ShopSender>
          size="small"
          rowKey="id"
          pagination={false}
          loading={mine.isLoading}
          dataSource={(mine.data ?? []).filter((s) => s.assigned)}
          locale={{ emptyText: "No sender ID assigned to this shop" }}
          columns={[
            { title: "Sender", dataIndex: "sender" },
            {
              title: "Default for",
              render: (_: unknown, s) => (
                <>
                  {s.defaultTransactional ? <Tag>Transactional</Tag> : null}
                  {s.defaultPromotional ? <Tag>Promotional</Tag> : null}
                </>
              ),
            },
            {
              title: "",
              render: (_: unknown, s) => (
                <Button
                  size="small"
                  danger
                  aria-label={`Remove ${s.sender}`}
                  onClick={() => unassign.mutate(s.id)}
                >
                  Remove
                </Button>
              ),
            },
          ]}
        />
      ) : null}
    </Card>
  );
}

type Decision = {
  kind: "forward" | "approve" | "reject";
  request: MaskingRequest;
};

function MaskingReview() {
  const [status, setStatus] = useState<MaskingStatus | undefined>();
  const [decision, setDecision] = useState<Decision | null>(null);
  const [form] = Form.useForm();
  const list = useQuery<MaskingRequest[]>({
    queryKey: [MASKING, status],
    queryFn: () =>
      get(
        endpoints.messagingMaskingRequests +
          (status ? `?status=${status}` : ""),
      ),
  });
  const run = useAction(
    (v: { kind: Decision["kind"]; id: number; body: object }) =>
      post(
        v.kind === "forward"
          ? endpoints.messagingMaskingForward(v.id)
          : v.kind === "approve"
            ? endpoints.messagingMaskingApprove(v.id)
            : endpoints.messagingMaskingReject(v.id),
        v.body,
      ),
    "Done.",
    [MASKING, SENDERS, SHOP_SENDERS],
  );
  const close = () => {
    setDecision(null);
    form.resetFields();
  };
  return (
    <Card
      title="Brand name requests"
      extra={
        <Select
          allowClear
          aria-label="Request status"
          placeholder="All"
          style={{ width: 160 }}
          value={status}
          onChange={setStatus}
          options={MASKING_STATUSES.map((s) => ({
            value: s,
            label: s.toLowerCase(),
          }))}
        />
      }
    >
      <Table<MaskingRequest>
        size="small"
        rowKey="id"
        pagination={false}
        loading={list.isLoading}
        dataSource={list.data ?? []}
        scroll={{ x: true }}
        locale={{ emptyText: "No requests" }}
        columns={[
          {
            title: "Shop",
            dataIndex: "consumerId",
            render: (id: number) => `#${id}`,
          },
          { title: "Brand", dataIndex: "brandName" },
          { title: "Status", dataIndex: "status" },
          {
            title: "Setup fee",
            dataIndex: "feePoisha",
            render: (v: number) => formatTaka(v),
          },
          {
            title: "Documents",
            dataIndex: "documents",
            render: (docs: MaskingRequest["documents"]) => (
              <Space direction="vertical" size={0}>
                {docs.map((d) => (
                  <a key={d.kind} href={d.url} target="_blank" rel="noreferrer">
                    {d.kind}
                  </a>
                ))}
              </Space>
            ),
          },
          {
            title: "",
            render: (_: unknown, r) => (
              <Space>
                {r.status === "SUBMITTED" ? (
                  <Button
                    size="small"
                    aria-label={`Forward ${r.brandName}`}
                    onClick={() => setDecision({ kind: "forward", request: r })}
                  >
                    Forward
                  </Button>
                ) : null}
                {r.status === "SUBMITTED" || r.status === "FORWARDED" ? (
                  <>
                    <Button
                      size="small"
                      type="primary"
                      aria-label={`Approve ${r.brandName}`}
                      onClick={() =>
                        setDecision({ kind: "approve", request: r })
                      }
                    >
                      Approve
                    </Button>
                    <Button
                      size="small"
                      danger
                      aria-label={`Reject ${r.brandName}`}
                      onClick={() =>
                        setDecision({ kind: "reject", request: r })
                      }
                    >
                      Reject
                    </Button>
                  </>
                ) : null}
              </Space>
            ),
          },
        ]}
      />
      <Modal
        open={decision !== null}
        title={
          decision
            ? `${decision.kind[0].toUpperCase()}${decision.kind.slice(1)}: ${decision.request.brandName}`
            : ""
        }
        onCancel={close}
        onOk={() => form.submit()}
        okText="Confirm"
        confirmLoading={run.isPending}
      >
        <Form
          form={form}
          layout="vertical"
          onFinish={(v: {
            note?: string;
            reason?: string;
            sender?: string;
            dt?: boolean;
            dp?: boolean;
          }) => {
            if (!decision) return;
            const { kind, request } = decision;
            const body =
              kind === "reject"
                ? { reason: v.reason }
                : kind === "approve"
                  ? {
                      sender: v.sender?.trim() || undefined,
                      note: v.note?.trim() || undefined,
                      default_transactional: !!v.dt,
                      default_promotional: !!v.dp,
                    }
                  : { note: v.note?.trim() || undefined };
            run.mutate({ kind, id: request.id, body }, { onSuccess: close });
          }}
        >
          {decision?.kind === "reject" ? (
            <Form.Item
              name="reason"
              label="Reason (the shop sees it)"
              rules={[{ required: true, message: "Give a reason" }]}
            >
              <Input.TextArea aria-label="Reason" rows={3} />
            </Form.Item>
          ) : (
            <Form.Item name="note" label="Note">
              <Input aria-label="Note" />
            </Form.Item>
          )}
          {decision?.kind === "approve" ? (
            <>
              <Form.Item
                name="sender"
                label="Approved spelling (only if different)"
              >
                <Input aria-label="Approved spelling" />
              </Form.Item>
              <Form.Item name="dt" valuePropName="checked">
                <Checkbox>Default for transactional</Checkbox>
              </Form.Item>
              <Form.Item name="dp" valuePropName="checked">
                <Checkbox>Default for promotional</Checkbox>
              </Form.Item>
            </>
          ) : null}
        </Form>
      </Modal>
    </Card>
  );
}

/** Sender ID list, assignment to shops, and brand-name (masking) request review */
export default function SendersTab() {
  return (
    <>
      <SenderList />
      <Assignment />
      <MaskingReview />
    </>
  );
}
