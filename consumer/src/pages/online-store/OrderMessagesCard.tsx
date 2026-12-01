import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, Card, Switch, Typography } from "antd";
import { storeApi } from "../../api/store-api";
import { Permissions } from "../../constants/permissions";
import { queryKeys, queryStaleTimeMap } from "../../constants/queryKeys";
import { useAuthStore } from "../../stores/authStore";
import { useMessageStore } from "../../stores/messageStore";
import type {
  OrderMessageSample,
  OrderMessageSwitch,
} from "../../types/store.types";
import { getErrorMessage } from "../../utils/api-error";
import { formatPoisha } from "../../utils/sms-money";

const { Text } = Typography;

interface Row {
  key: OrderMessageSwitch;
  channel: "sms" | "email";
  title: string;
  hint: string;
  sample?: "cod_sms" | "paid_sms";
}

const ROWS: Row[] = [
  {
    key: "cod_sms",
    channel: "sms",
    title: "Cash on delivery order placed: SMS",
    hint: "Sent when a customer places a cash on delivery order: the order number, the items, the total and what to pay on delivery.",
    sample: "cod_sms",
  },
  {
    key: "cod_email",
    channel: "email",
    title: "Cash on delivery order placed: email",
    hint: "The same message by email, only when the customer gave an email address.",
  },
  {
    key: "paid_sms",
    channel: "sms",
    title: "Online payment received: SMS",
    hint: "Sent once the payment is confirmed by the gateway, or by your staff for bKash and Nagad send money: the amount paid and the transaction id.",
    sample: "paid_sms",
  },
  {
    key: "paid_email",
    channel: "email",
    title: "Online payment received: email",
    hint: "The same message by email, only when the customer gave an email address.",
  },
];

function Cost({ sample }: { sample: OrderMessageSample }) {
  return (
    <div className="mt-1">
      <Text type="secondary">
        Example: {sample.text}
        <br />
        {sample.segments} {sample.segments === 1 ? "part" : "parts"} (
        {sample.encoding}), costs {formatPoisha(sample.per_message_poisha)} for
        each message from your SMS balance.
      </Text>
    </div>
  );
}

/**
 * Online Store → Settings → Order messages (D-111). Four switches, all off at first. The SMS switches need "Order SMS switches"
 * and a plan with SMS; the email switches need "Order email switches" and a plan with email. Everyone who can see the store sees them.
 */
export default function OrderMessagesCard() {
  const queryClient = useQueryClient();
  const { messageApi } = useMessageStore();
  const permissions = useAuthStore((s) => s.user?.permissions ?? []);
  const canSms = permissions.includes(Permissions.online_store_messages_sms);
  const canEmail = permissions.includes(
    Permissions.online_store_messages_email,
  );
  const query = useQuery({
    queryKey: [queryKeys.storeOrderMessages],
    queryFn: storeApi.orderMessages,
    staleTime: queryStaleTimeMap[queryKeys.storeOrderMessages],
  });
  const save = useMutation({
    mutationFn: (change: Partial<Record<OrderMessageSwitch, boolean>>) =>
      storeApi.updateOrderMessages(change),
    onSuccess: (next) => {
      queryClient.setQueryData([queryKeys.storeOrderMessages], next);
      messageApi?.success("Order messages saved.");
    },
    onError: (error) =>
      messageApi?.error(
        getErrorMessage(error, "The order messages could not be saved."),
      ),
  });
  const data = query.data;

  return (
    <Card title="Order messages">
      <p className="mb-4">
        Tell customers about their order automatically. Everything is off until
        you turn it on. These messages are about the customer&apos;s own order,
        so they go on the transactional route. The invoice (Messaging, Digital
        invoice) is a separate message sent when you confirm the order; it is
        not repeated here.
      </p>
      {query.isError ? (
        <Alert
          type="error"
          message={getErrorMessage(
            query.error,
            "The order messages could not be loaded.",
          )}
        />
      ) : null}
      {data
        ? ROWS.map((row) => {
            const allowed = row.channel === "sms" ? canSms : canEmail;
            const available =
              row.channel === "sms" ? data.sms_available : data.email_available;
            const why = !available
              ? row.channel === "sms"
                ? "Your plan does not include SMS."
                : "Your plan does not include email."
              : !allowed
                ? row.channel === "sms"
                  ? "You need the Order SMS switches permission to change this."
                  : "You need the Order email switches permission to change this."
                : null;
            return (
              <div
                key={row.key}
                className="mb-3"
                style={{ display: "flex", gap: 12, alignItems: "flex-start" }}
              >
                <Switch
                  aria-label={row.title}
                  checked={data[row.key]}
                  // Turning a channel off is always possible when the person may change it; on needs the plan
                  disabled={!allowed || (!available && !data[row.key])}
                  loading={
                    save.isPending && save.variables?.[row.key] !== undefined
                  }
                  onChange={(checked) => save.mutate({ [row.key]: checked })}
                />
                <div>
                  <strong>{row.title}</strong>
                  <div>
                    <Text type="secondary">{row.hint}</Text>
                  </div>
                  {why ? (
                    <div>
                      <Text type="warning">{why}</Text>
                    </div>
                  ) : null}
                  {row.sample ? (
                    <Cost sample={data.samples[row.sample]} />
                  ) : null}
                </div>
              </div>
            );
          })
        : null}
    </Card>
  );
}
