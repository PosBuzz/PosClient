import { Button, Form, Input, Typography } from "antd";
import { useEffect, useState } from "react";
import { getErrorMessage } from "../utils/api-error";
import { useMessageStore } from "../stores/messageStore";

const { Text } = Typography;
const RESEND_COOLDOWN_SECONDS = 60;

interface Props {
  /** Verifies the 6-digit code; rejects with the server's error on a wrong code */
  onVerify: (code: string) => Promise<void>;
  /** Asks for another code; rejects with a 429 while the cooldown runs */
  onResend: () => Promise<void>;
  onBack: () => void;
}

/** Second step of two-step login: the 6-digit code that was emailed after the password was accepted */
export default function TwoFactorCodeStep({
  onVerify,
  onResend,
  onBack,
}: Props) {
  const { messageApi } = useMessageStore();
  const [loading, setLoading] = useState(false);
  const [secondsLeft, setSecondsLeft] = useState(RESEND_COOLDOWN_SECONDS);

  useEffect(() => {
    if (secondsLeft <= 0) return;
    const timer = setTimeout(() => setSecondsLeft((s) => s - 1), 1000);
    return () => clearTimeout(timer);
  }, [secondsLeft]);

  const submit = async ({ code }: { code: string }) => {
    setLoading(true);
    try {
      await onVerify(code.trim());
    } catch (err) {
      messageApi?.error(
        getErrorMessage(err, "The code is wrong or has expired."),
      );
    } finally {
      setLoading(false);
    }
  };

  const resend = async () => {
    try {
      await onResend();
      setSecondsLeft(RESEND_COOLDOWN_SECONDS);
      messageApi?.success("A new code was sent.");
    } catch (err) {
      messageApi?.error(getErrorMessage(err, "Could not send a new code."));
    }
  };

  return (
    <Form onFinish={submit} layout="vertical" initialValues={{ code: "" }}>
      <Text type="secondary" className="block mb-4">
        We emailed you a 6-digit code. Enter it to finish signing in. It works
        for 10 minutes.
      </Text>
      <Form.Item
        label="Code"
        name="code"
        rules={[
          { required: true, message: "Please enter the 6-digit code." },
          // 6 digits in production; staging can set FIXED_OTP_CODE (4 to 8 digits, D-140), and the server checks the exact value
          { pattern: /^\s*\d{4,8}\s*$/, message: "The code is 6 digits." },
        ]}
      >
        <Input
          inputMode="numeric"
          autoComplete="one-time-code"
          maxLength={8}
          placeholder="123456"
          className="border-2 rounded-md p-2"
        />
      </Form.Item>
      <Form.Item>
        <Button type="primary" htmlType="submit" block loading={loading}>
          Verify
        </Button>
      </Form.Item>
      <div className="flex justify-between items-center">
        <Button type="link" onClick={onBack} className="px-0!">
          Back
        </Button>
        <Button
          type="link"
          onClick={resend}
          disabled={secondsLeft > 0}
          className="px-0!"
        >
          {secondsLeft > 0
            ? `Send a new code in ${secondsLeft}s`
            : "Send a new code"}
        </Button>
      </div>
    </Form>
  );
}
