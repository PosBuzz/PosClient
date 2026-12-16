import { useQuery } from "@tanstack/react-query";
import { Alert, Form, Radio, Typography } from "antd";
import { salesApi } from "../../api/sales-api";
import { Money } from "../../components/Currency";
import type { CancelPreview } from "../../types/sale.types";
import { getErrorMessage } from "../../utils/api-error";

/**
 * Shown in the edit dialog when a website order is being cancelled (D-120). It says plainly that money was received and how much,
 * and makes staff choose: refund to the online gateway (when the gateway can and the person may), or cancel without a refund.
 * Nothing is chosen for them. Redeemed reward points are given back either way, and the dialog says so.
 */
export default function CancelRefundChoice({ saleId }: { saleId: number }) {
  const preview = useQuery({
    queryKey: ["online-order-cancel-preview", saleId],
    queryFn: () => salesApi.getCancelPreview(saleId),
    staleTime: 0,
  });
  if (preview.isError) {
    return (
      <Alert
        type="error"
        showIcon
        style={{ marginBottom: 16 }}
        message={getErrorMessage(
          preview.error,
          "Could not check the payments on this order.",
        )}
      />
    );
  }
  const data = preview.data;
  if (!data || !data.is_web || data.already_cancelled) return null;
  return <Panel data={data} />;
}

function Panel({ data }: { data: CancelPreview }) {
  const gateway = data.gateway;
  const canRefund = Boolean(
    gateway?.can_refund && data.can_refund_permission && data.needs_choice,
  );
  const refundReason = !gateway
    ? "This order was not paid through a gateway that can refund it."
    : !gateway.can_refund
      ? `${gateway.label} refunds are done in the ${gateway.label} panel. Refund it there, then cancel without a refund.`
      : !data.can_refund_permission
        ? "You do not have the permission to refund online payments."
        : null;
  return (
    <div style={{ marginBottom: 16 }} data-testid="cancel-refund-choice">
      {data.needs_choice ? (
        <>
          <Alert
            type="warning"
            showIcon
            style={{ marginBottom: 12 }}
            message={
              <>
                Money was received on this order: <Money value={data.received_amount} />
              </>
            }
            description="Cancelling does not return it to the customer by itself. Choose what happens to the money."
          />
          <Form.Item
            name="refund_choice"
            label="What happens to the money?"
            rules={[
              { required: true, message: "Choose whether to refund the money" },
            ]}
          >
            <Radio.Group style={{ display: "grid", gap: 8 }}>
              <Radio value="REFUND_TO_GATEWAY" disabled={!canRefund}>
                Refund{" "}
                {gateway?.can_refund ? (
                  <Money
                    value={Math.min(gateway.amount_left, data.received_amount)}
                  />
                ) : null}{" "}
                to the online gateway{gateway ? ` (${gateway.label})` : ""}
              </Radio>
              {refundReason ? (
                <Typography.Text
                  type="secondary"
                  style={{ marginLeft: 24, fontSize: 12 }}
                >
                  {refundReason}
                </Typography.Text>
              ) : null}
              <Radio value="NO_REFUND">
                Cancel without a refund (this choice is recorded)
              </Radio>
            </Radio.Group>
          </Form.Item>
          {data.other_amount > 0 && gateway?.can_refund ? (
            <Typography.Text type="secondary">
              <Money value={data.other_amount} /> was received another way (for
              example send-money). The gateway cannot return it: refund it to the
              customer yourself.
            </Typography.Text>
          ) : null}
        </>
      ) : null}
      {data.points_to_return > 0 ? (
        <Alert
          type="info"
          showIcon
          style={{ marginTop: 12 }}
          message={`${data.points_to_return} reward points the customer spent on this order will be given back.`}
        />
      ) : null}
    </div>
  );
}
