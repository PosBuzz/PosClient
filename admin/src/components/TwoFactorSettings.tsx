import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Button,
  Card,
  Form,
  Input,
  Modal,
  Space,
  Switch,
  Tag,
  Typography,
} from "antd";
import { useState } from "react";
import { endpoints } from "../api/endpoints";
import { get, patch, post } from "../api/http";
import { useMessageStore } from "../stores/messageStore";
import { getErrorMessage } from "../utils/api-error";

const { Text } = Typography;

export interface TwoFactorStatus {
  enabled: boolean;
  forced: boolean;
  emailConfirmed: boolean;
  emailConfigured: boolean;
  enforced: boolean;
  email: string;
  canDisable: boolean;
}

type Flow = { kind: "confirm" } | { kind: "toggle"; enabled: boolean } | null;

/**
 * The person's own two-step login: confirm the email with a code (needed before it is enforced), and switch it on or
 * off. A change needs the password and a fresh emailed code (PLAN 27.4 Q10a). Super-admins are always on and cannot turn it off.
 */
export default function TwoFactorSettings() {
  const { messageApi } = useMessageStore();
  const queryClient = useQueryClient();
  const [form] = Form.useForm();
  const [flow, setFlow] = useState<Flow>(null);
  const [challengeId, setChallengeId] = useState<string | null>(null);

  const status = useQuery<TwoFactorStatus>({
    queryKey: ["two-factor-status"],
    queryFn: () => get(endpoints.twoFactorStatus),
  });

  const close = () => {
    setFlow(null);
    setChallengeId(null);
    form.resetFields();
  };

  const sendCode = useMutation({
    mutationFn: async (kind: "confirm" | "toggle") =>
      (await post(
        kind === "confirm"
          ? endpoints.twoFactorEmailSendCode
          : endpoints.twoFactorSettingsSendCode,
        {},
      )) as { challengeId: string },
    onSuccess: (data) => {
      setChallengeId(data.challengeId);
      messageApi?.success("We emailed you a code.");
    },
    onError: (err) =>
      messageApi?.error(getErrorMessage(err, "Could not send the code.")),
  });

  const submit = useMutation({
    mutationFn: async (values: { code: string; password?: string }) => {
      if (flow?.kind === "confirm") {
        return post(endpoints.twoFactorEmailConfirm, {
          challengeId,
          code: values.code.trim(),
        });
      }
      return patch(endpoints.twoFactorSettings, {
        enabled: (flow as { enabled: boolean }).enabled,
        password: values.password,
        challengeId,
        code: values.code.trim(),
      });
    },
    onSuccess: async () => {
      messageApi?.success(
        flow?.kind === "confirm"
          ? "Email confirmed."
          : "Two-step login updated.",
      );
      close();
      await queryClient.invalidateQueries({ queryKey: ["two-factor-status"] });
    },
    onError: (err) =>
      messageApi?.error(getErrorMessage(err, "The change was not saved.")),
  });

  const data = status.data;
  const start = (next: Exclude<Flow, null>) => {
    setFlow(next);
    sendCode.mutate(next.kind);
  };

  return (
    <Card title="Two-step login" className="mb-6!" loading={status.isLoading}>
      {data && (
        <Space direction="vertical" size="middle" className="w-full">
          <Text>
            When you sign in, we email a 6-digit code to the email address of
            your account.{" "}
            {data.enforced ? (
              <Tag color="green">On</Tag>
            ) : (
              <Tag>Not enforced yet</Tag>
            )}
          </Text>
          {!data.emailConfigured && (
            <Text type="warning">
              This server cannot send email yet, so two-step login is not
              enforced.
            </Text>
          )}
          {!data.emailConfirmed && (
            <>
              <Text>
                Confirm your email to keep your account secure. Two-step login
                starts once it is confirmed.
              </Text>
              <Button
                type="primary"
                onClick={() => start({ kind: "confirm" })}
                disabled={!data.emailConfigured}
              >
                Confirm my email
              </Button>
            </>
          )}
          {data.emailConfirmed && (
            <Space>
              <Switch
                aria-label="Two-step login"
                checked={data.enabled}
                disabled={!data.canDisable}
                onChange={(checked) =>
                  start({ kind: "toggle", enabled: checked })
                }
              />
              <Text>
                {data.canDisable
                  ? data.enabled
                    ? "On"
                    : "Off"
                  : "Always on for your account"}
              </Text>
            </Space>
          )}
        </Space>
      )}
      <Modal
        open={flow !== null}
        title={
          flow?.kind === "confirm"
            ? "Confirm your email"
            : "Change two-step login"
        }
        onCancel={close}
        onOk={() => form.submit()}
        okText="Confirm"
        confirmLoading={submit.isPending}
        okButtonProps={{ disabled: !challengeId }}
        destroyOnHidden
      >
        <Form
          form={form}
          layout="vertical"
          onFinish={(values) => submit.mutate(values)}
        >
          <Text type="secondary" className="block mb-4">
            {challengeId
              ? "We emailed you a 6-digit code."
              : "Sending a code to your email..."}
          </Text>
          {flow?.kind === "toggle" && (
            <Form.Item
              label="Password"
              name="password"
              rules={[
                { required: true, message: "Please input your password!" },
              ]}
            >
              <Input.Password autoComplete="current-password" />
            </Form.Item>
          )}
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
            />
          </Form.Item>
        </Form>
      </Modal>
    </Card>
  );
}
