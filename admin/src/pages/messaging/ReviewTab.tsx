import { useQuery } from "@tanstack/react-query";
import {
  Button,
  Card,
  Form,
  Input,
  Modal,
  Space,
  Switch,
  Table,
  Tag,
} from "antd";
import { useState } from "react";
import { endpoints } from "../../api/endpoints";
import { get, patch, post } from "../../api/http";
import { useAction } from "./useAction";
import type { FlaggedMessage, Keyword } from "./types";

const FLAGGED = "messaging-flagged";
const KEYWORDS = "messaging-keywords";

function Flagged() {
  const [rejecting, setRejecting] = useState<FlaggedMessage | null>(null);
  const [reason, setReason] = useState("");
  const list = useQuery<FlaggedMessage[]>({
    queryKey: [FLAGGED],
    queryFn: () => get(endpoints.messagingFlagged),
  });
  const approve = useAction(
    (id: string) => post(endpoints.messagingFlaggedApprove(id), {}),
    "Approved. The message goes out.",
    [FLAGGED],
  );
  const reject = useAction(
    (v: { id: string; reason?: string }) =>
      post(endpoints.messagingFlaggedReject(v.id), { reason: v.reason }),
    "Rejected. The message is not sent and the shop is not charged.",
    [FLAGGED],
  );
  return (
    <Card title="Held for review" className="mb-4!">
      <Table<FlaggedMessage>
        size="small"
        rowKey="id"
        pagination={false}
        loading={list.isLoading}
        dataSource={list.data ?? []}
        scroll={{ x: true }}
        locale={{ emptyText: "Nothing is waiting for review" }}
        columns={[
          {
            title: "Shop",
            dataIndex: "consumerId",
            render: (id: number) => `#${id}`,
          },
          { title: "To", dataIndex: "to" },
          { title: "Message", dataIndex: "body", width: 320 },
          {
            title: "Why",
            render: (_: unknown, m) => (
              <Tag color="orange">
                {m.flagCategory ?? "flagged"}
                {m.flagKeyword ? `: ${m.flagKeyword}` : ""}
              </Tag>
            ),
          },
          {
            title: "",
            render: (_: unknown, m) => (
              <Space>
                <Button
                  size="small"
                  type="primary"
                  aria-label={`Approve message ${m.id}`}
                  onClick={() => approve.mutate(m.id)}
                >
                  Approve
                </Button>
                <Button
                  size="small"
                  danger
                  aria-label={`Reject message ${m.id}`}
                  onClick={() => setRejecting(m)}
                >
                  Reject
                </Button>
              </Space>
            ),
          },
        ]}
      />
      <Modal
        open={rejecting !== null}
        title="Reject this message"
        okText="Reject"
        okButtonProps={{ danger: true }}
        onCancel={() => setRejecting(null)}
        onOk={() => {
          reject.mutate(
            { id: rejecting!.id, reason: reason.trim() || undefined },
            {
              onSuccess: () => {
                setRejecting(null);
                setReason("");
              },
            },
          );
        }}
      >
        <Input.TextArea
          aria-label="Reason"
          rows={3}
          placeholder="Reason (optional)"
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
      </Modal>
    </Card>
  );
}

function Keywords() {
  const [form] = Form.useForm();
  const list = useQuery<Keyword[]>({
    queryKey: [KEYWORDS],
    queryFn: () => get(endpoints.messagingKeywords),
  });
  const add = useAction(
    (b: { keyword: string; category: string }) =>
      post(endpoints.messagingKeywords, b),
    "Keyword added.",
    [KEYWORDS],
  );
  const toggle = useAction(
    (v: { id: number; active: boolean }) =>
      patch(endpoints.messagingKeyword(v.id), { active: v.active }),
    "Keyword updated.",
    [KEYWORDS],
  );
  return (
    <Card title="Banned-content keywords">
      <Form
        form={form}
        layout="inline"
        className="mb-4"
        onFinish={(v) =>
          add.mutate(
            { keyword: v.keyword.trim(), category: v.category.trim() },
            { onSuccess: () => form.resetFields() },
          )
        }
      >
        <Form.Item
          name="keyword"
          rules={[{ required: true, message: "Enter the keyword" }]}
        >
          <Input aria-label="Keyword" placeholder="Keyword" />
        </Form.Item>
        <Form.Item
          name="category"
          rules={[{ required: true, message: "Enter the category" }]}
        >
          <Input
            aria-label="Category"
            placeholder="Category (gambling, adult...)"
          />
        </Form.Item>
        <Button htmlType="submit" loading={add.isPending}>
          Add
        </Button>
      </Form>
      <Table<Keyword>
        size="small"
        rowKey="id"
        pagination={false}
        loading={list.isLoading}
        dataSource={list.data ?? []}
        columns={[
          { title: "Keyword", dataIndex: "keyword" },
          { title: "Category", dataIndex: "category" },
          {
            title: "Active",
            dataIndex: "active",
            render: (a: boolean, k) => (
              <Switch
                aria-label={`Active ${k.keyword}`}
                checked={a}
                onChange={(active) => toggle.mutate({ id: k.id, active })}
              />
            ),
          },
        ]}
      />
    </Card>
  );
}

/** Flagged-content review queue and the keyword list */
export default function ReviewTab() {
  return (
    <>
      <Flagged />
      <Keywords />
    </>
  );
}
