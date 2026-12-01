import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, Button, Descriptions, List, Modal, Popconfirm, Tag } from "antd";
import { useState } from "react";
import { storeApi } from "../../api/store-api";
import { queryKeys } from "../../constants/queryKeys";
import { useMessageStore } from "../../stores/messageStore";
import { getErrorMessage } from "../../utils/api-error";
import PaymentChecks from "./PaymentChecks";

/** How a web order is being paid: the customer's choice, gateway attempts, and the staff actions (verify send money, refund). */
export default function OrderPaymentModal({
  saleId,
  onClose,
  onChanged,
}: {
  saleId: number | null;
  onClose: () => void;
  onChanged: () => void;
}) {
  const queryClient = useQueryClient();
  const { messageApi } = useMessageStore();
  const [busy, setBusy] = useState(false);
  const key = [queryKeys.storeOrderPayment, saleId];
  const { data, error } = useQuery({
    queryKey: key,
    queryFn: () => storeApi.orderPayment(saleId as number),
    enabled: saleId !== null,
  });
  const checkAgain = async (attemptId: string) => {
    setBusy(true);
    try {
      const { check } = await storeApi.checkPayment(saleId as number, attemptId);
      await queryClient.invalidateQueries({ queryKey: key });
      onChanged();
      if (check.paid) messageApi?.success(check.message);
      else messageApi?.info(check.message);
    } catch (e) {
      messageApi?.error(getErrorMessage(e, "That could not be done."));
    } finally {
      setBusy(false);
    }
  };
  const run = async (work: () => Promise<unknown>, done: string) => {
    setBusy(true);
    try {
      await work();
      await queryClient.invalidateQueries({ queryKey: key });
      onChanged();
      messageApi?.success(done);
    } catch (e) {
      messageApi?.error(getErrorMessage(e, "That could not be done."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title={data ? `Payment for ${data.order_number}` : "Payment"}
      open={saleId !== null}
      onCancel={onClose}
      footer={null}
      destroyOnHidden
    >
      {error ? (
        <Alert type="error" message={getErrorMessage(error, "Could not load the payment.")} />
      ) : null}
      {data ? (
        <>
          {data.unconfirmed_message ? (
            <Alert
              style={{ marginBottom: 12 }}
              type="warning"
              showIcon
              message={data.unconfirmed_message}
              description="The customer's payment page reported a payment, but the gateway never confirmed it. Look for it in the gateway panel before you ship or ask for another payment."
            />
          ) : null}
          <Descriptions size="small" column={1} bordered>
            <Descriptions.Item label="Customer chose">{data.method_label}</Descriptions.Item>
            {data.customer_reference ? (
              <Descriptions.Item label="Transaction ID the customer gave">
                {data.customer_reference}
              </Descriptions.Item>
            ) : null}
            <Descriptions.Item label="Payment status">
              <Tag>{data.payment_status.toUpperCase()}</Tag> still owed ৳{data.due.toFixed(2)}
            </Descriptions.Item>
          </Descriptions>
          {data.can_verify_manual ? (
            <Popconfirm
              title="Did the money arrive in your account?"
              description="This records the payment on the order."
              okText="Yes, verify"
              onConfirm={() => run(() => storeApi.verifyManual(data.sale_id), "Payment verified.")}
            >
              <Button type="primary" loading={busy} style={{ marginTop: 12 }}>
                Verify payment
              </Button>
            </Popconfirm>
          ) : null}
          {data.attempts.length ? (
            <List
              style={{ marginTop: 12 }}
              header="Online payment tries"
              size="small"
              dataSource={data.attempts}
              renderItem={(a) => (
                <List.Item>
                  <div style={{ width: "100%", minWidth: 0 }}>
                    {a.gateway} ({a.mode === "LIVE" ? "Live" : "Sandbox"}): ৳{a.amount.toFixed(2)}, {a.status.replace("_", " ").toLowerCase()}
                    {a.transaction_id ? `, ${a.transaction_id}` : ""}
                    {a.failure_reason ? (
                      <div>
                        <Tag color="red">Needs attention: {a.failure_reason.replace(/_/g, " ").toLowerCase()}</Tag>
                      </div>
                    ) : null}
                    {a.risk_flagged ? (
                      <div>
                        <Tag color="orange">Risky payment: check it before you ship</Tag>
                      </div>
                    ) : null}
                    {a.refunds.map((r) => (
                      <div key={r.id}>
                        Refund ৳{r.amount.toFixed(2)}: {r.status === "PENDING" ? "started, not paid back yet" : r.status.toLowerCase()}
                        {r.message ? ` (${r.message})` : ""}
                        {r.status === "FAILED" && data.access.refund ? (
                          <Button size="small" type="link" onClick={() => run(() => storeApi.retryRefund(r.id), "Refund sent again.")}>
                            Try again
                          </Button>
                        ) : null}
                      </div>
                    ))}
                    {a.unconfirmed && data.access.manage_order ? (
                      <div style={{ marginTop: 6 }}>
                        <Button size="small" loading={busy} onClick={() => checkAgain(a.id)}>
                          Check again
                        </Button>
                      </div>
                    ) : null}
                    {a.checks?.length ? <PaymentChecks checks={a.checks} /> : null}
                  </div>
                </List.Item>
              )}
            />
          ) : null}
          {data.refund?.unrecorded && data.refund.can_refund ? (
            <Popconfirm
              title={`Refund ৳${data.refund.amount_left.toFixed(2)} to ${data.refund.label}?`}
              description="This money was taken but is not on the order."
              okText="Refund"
              onConfirm={() =>
                run(
                  () => storeApi.refundOrderPayment(data.sale_id, data.refund!.amount_left),
                  "Refund sent.",
                )
              }
            >
              <Button danger loading={busy} style={{ marginTop: 12 }}>
                Refund the unrecorded payment
              </Button>
            </Popconfirm>
          ) : data.refund?.can_refund ? (
            <Alert
              style={{ marginTop: 12 }}
              type="info"
              message={`To refund to ${data.refund.label}, process a return and choose "Refund to the online gateway".`}
            />
          ) : null}
        </>
      ) : null}
    </Modal>
  );
}
