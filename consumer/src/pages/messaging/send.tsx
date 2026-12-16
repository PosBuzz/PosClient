import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, Button, Card, Form, Input, Select } from "antd";
import { useMemo, useRef, useState } from "react";
import { smsApi } from "../../api/sms-api";
import LowBalanceBanner from "../../components/LowBalanceBanner";
import PageTitle from "../../components/PageTitle";
import { queryKeys, queryStaleTimeMap } from "../../constants/queryKeys";
import { getErrorMessage } from "../../utils/api-error";
import { setPageTitle } from "../../utils/setPageTitle";
import { formatPoisha } from "../../utils/sms-money";
import { countSegments } from "../../utils/sms-segments";
import type { SendSmsResult } from "../../types/sms.types";

const newKey = () => globalThis.crypto.randomUUID();

/** What a shop reads after pressing Send; a held or unfunded message is not an error, it is in the log with this reason. */
export function describeResult(result: SendSmsResult): {
  type: "success" | "warning" | "error";
  text: string;
} {
  switch (result.status) {
    case "no_balance":
      return {
        type: "error",
        text: `Not sent: no balance. You need ${formatPoisha(
          Math.max(0, result.needed_poisha - result.available_poisha),
        )} more.`,
      };
    case "opted_out":
      return { type: "warning", text: "Not sent: the customer opted out." };
    case "capped":
      return {
        type: "warning",
        text: "Not sent: the weekly promotional limit for this customer is reached.",
      };
    case "flagged":
      return {
        type: "warning",
        text: "Held for review: the text may break the content rules. It is in the message log.",
      };
    case "duplicate":
      return {
        type: "success",
        text: "This message was already sent. It is in the message log.",
      };
    default:
      return {
        type: "success",
        text: "Message queued. Follow it in the message log.",
      };
  }
}

/** Messaging → Send SMS: one message now, with a live part counter and the cost before sending. */
export default function SendSms() {
  const queryClient = useQueryClient();
  const [form] = Form.useForm();
  const [body, setBody] = useState("");
  const [senderId, setSenderId] = useState<string | undefined>();
  const [result, setResult] = useState<SendSmsResult | null>(null);
  // One key per message being written: a double click or a retry after a network error sends it once
  const key = useRef(newKey());

  const senders = useQuery({
    queryKey: [queryKeys.smsSenderIds],
    queryFn: smsApi.senderIds,
    staleTime: queryStaleTimeMap[queryKeys.smsSenderIds],
  });
  const assigned = (senders.data ?? []).filter((s) => s.assigned && s.active);
  const chosen = assigned.find((s) => s.sender === senderId);
  const masked = chosen ? chosen.masked : false;

  const count = useMemo(() => countSegments(body), [body]);
  const quote = useQuery({
    queryKey: ["sms-quote", body, masked],
    queryFn: () => smsApi.quote(body, masked),
    enabled: body.trim().length > 0,
    staleTime: queryStaleTimeMap[queryKeys.smsPrices],
  });

  const send = useMutation({
    mutationFn: (values: { to: string }) =>
      smsApi.send({
        to: values.to.trim(),
        body,
        sender_id: senderId,
        idempotency_key: key.current,
      }),
    onSuccess: (data) => {
      setResult(data);
      key.current = newKey();
      if (data.status !== "no_balance") {
        form.resetFields();
        setBody("");
      }
      queryClient.invalidateQueries({ queryKey: [queryKeys.smsBalance] });
      queryClient.invalidateQueries({ queryKey: [queryKeys.smsMessages] });
    },
  });

  const outcome = result ? describeResult(result) : null;

  return (
    <>
      {setPageTitle("Send SMS")}
      <PageTitle
        title="Send SMS"
        breadcrumbs={[{ title: "Dashboard", href: "/" }, { title: "Send SMS" }]}
      />
      <LowBalanceBanner />
      <Card>
        <Form
          form={form}
          layout="vertical"
          onFinish={(values) => {
            setResult(null);
            send.mutate(values);
          }}
        >
          <Form.Item
            label="Phone number"
            name="to"
            rules={[
              { required: true, message: "Enter the phone number" },
              {
                pattern: /^(\+?88)?01[3-9]\d{8}$/,
                message: "Use a Bangladeshi mobile number like 01712345678",
              },
            ]}
          >
            <Input placeholder="01XXXXXXXXX" inputMode="tel" />
          </Form.Item>
          <Form.Item label="Send from">
            <Select
              allowClear
              placeholder="Default sender"
              aria-label="Send from"
              value={senderId}
              onChange={setSenderId}
              options={assigned.map((s) => ({
                value: s.sender,
                label: s.masked ? `${s.sender} (brand name)` : s.sender,
              }))}
            />
          </Form.Item>
          <Form.Item label="Message">
            <Input.TextArea
              aria-label="Message"
              rows={5}
              value={body}
              onChange={(e) => setBody(e.target.value)}
            />
            <div className="mt-1">
              {count.units} characters, {count.segments}{" "}
              {count.segments === 1 ? "part" : "parts"} ({count.encoding},{" "}
              {count.perSegment} per part)
            </div>
            {count.encoding === "UCS-2" && body ? (
              <div>
                Bangla letters and emoji use more space, so each part is
                shorter.
              </div>
            ) : null}
          </Form.Item>
          {quote.data ? (
            <Alert
              className="mb-4!"
              type="info"
              message={`Cost: ${formatPoisha(quote.data.totalPoisha)} (${quote.data.segments} ${
                quote.data.segments === 1 ? "part" : "parts"
              } × ${formatPoisha(quote.data.unitPoisha)})`}
              description={
                quote.data.warnings.length ? (
                  <ul className="m-0 pl-4">
                    {quote.data.warnings.map((w) => (
                      <li key={w}>{w}</li>
                    ))}
                  </ul>
                ) : undefined
              }
            />
          ) : null}
          {send.isError ? (
            <Alert
              className="mb-4!"
              type="error"
              role="alert"
              message={getErrorMessage(
                send.error,
                "The message could not be sent.",
              )}
            />
          ) : null}
          {outcome ? (
            <Alert
              className="mb-4!"
              type={outcome.type}
              showIcon
              message={outcome.text}
            />
          ) : null}
          <Button
            type="primary"
            htmlType="submit"
            loading={send.isPending}
            disabled={!body.trim()}
          >
            Send
          </Button>
        </Form>
      </Card>
    </>
  );
}
