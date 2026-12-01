import { Button, Input, Space, Typography } from "antd";
import { useRef } from "react";
import { countSegments } from "../../utils/sms-segments";

/** Variables a message may use, with the plain meaning shown on hover (the same list the server accepts). */
export const MESSAGE_VARIABLES: Record<string, string> = {
  customer_name: "The customer's name",
  shop_name: "Your shop name",
  points: "The customer's reward points",
  due_amount: "What the customer still owes (taka)",
  last_purchase_date: "The date of the customer's last purchase",
  coupon_code: "The customer's own single-use promo code",
  offer_link: "A tracked link to your offer page",
  unsubscribe_link: "A link the customer can use to stop messages",
};

interface Props {
  value: string;
  onChange: (value: string) => void;
  /** Variables to offer; defaults to all */
  variables?: string[];
  rows?: number;
  /** An email: longer text, no SMS parts (D-112) */
  email?: boolean;
}

/** A message box with buttons that insert variables and a live part counter (70 Bangla or 160 English characters make one part). */
export default function MessageBodyField({
  value,
  onChange,
  variables = Object.keys(MESSAGE_VARIABLES),
  rows = 4,
  email = false,
}: Props) {
  const area = useRef<HTMLTextAreaElement | null>(null);
  const count = countSegments(value);
  const insert = (name: string) => {
    const token = `{${name}}`;
    const el = area.current;
    const start = el?.selectionStart ?? value.length;
    const end = el?.selectionEnd ?? value.length;
    onChange(value.slice(0, start) + token + value.slice(end));
  };
  return (
    <div>
      <Input.TextArea
        ref={(node) => {
          area.current = node?.resizableTextArea?.textArea ?? null;
        }}
        aria-label="Message"
        rows={rows}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        maxLength={email ? 5000 : 670}
      />
      <Space wrap className="mt-2">
        {variables.map((name) => (
          <Button
            key={name}
            size="small"
            title={MESSAGE_VARIABLES[name]}
            onClick={() => insert(name)}
          >
            {`{${name}}`}
          </Button>
        ))}
      </Space>
      {email ? (
        <Typography.Paragraph type="secondary" className="mt-2 mb-0">
          {value.length} of 5000 characters. A blank line starts a new
          paragraph. Every email ends with a link to unsubscribe, added for you.
        </Typography.Paragraph>
      ) : (
        <Typography.Paragraph type="secondary" className="mt-2 mb-0">
          {value.length} characters, {count.segments}{" "}
          {count.segments === 1 ? "part" : "parts"} ({count.encoding}). Write in
          Bangla for promotions: 70 characters make one part.
        </Typography.Paragraph>
      )}
    </div>
  );
}
