import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Button,
  Card,
  Form,
  Input,
  Modal,
  InputNumber,
  Popconfirm,
  Space,
  Switch,
  Table,
  Tag,
  Typography,
} from "antd";
import { useState } from "react";
import { endpoints } from "../../api/endpoints";
import { get, patch, post } from "../../api/http";
import PageTitle from "../../components/PageTitle";
import { useAuthStore } from "../../stores/authStore";
import { useMessageStore } from "../../stores/messageStore";
import { getErrorMessage } from "../../utils/api-error";
import { setPageTitle } from "../../utils/setPageTitle";

const { Text } = Typography;

interface FlaggedAdmin {
  kind: "super_admin" | "shop_admin";
  id: number;
  name: string;
  email: string;
  company_name: string | null;
  reason: string;
}
interface AuditRow {
  id: string | number;
  action: string;
  actor_type: string;
  actor_id: number | null;
  ip: string | null;
  created_at: string;
}
type AuditTarget = { type: "user" | "super-admin"; id: number; label: string };
interface SuperAdminRow {
  id: number;
  name: string;
  email: string;
}

/** Super-admin security controls (PLAN 21.2): force two-step login for shop Admins, bounced addresses, resets */
export default function Security() {
  const { messageApi } = useMessageStore();
  const queryClient = useQueryClient();
  const me = useAuthStore((state) => state.user);
  const [form] = Form.useForm();
  const [fixing, setFixing] = useState<FlaggedAdmin | null>(null);
  const [auditTarget, setAuditTarget] = useState<AuditTarget | null>(null);
  const [lookupId, setLookupId] = useState<number | null>(null);

  const audit = useQuery<AuditRow[]>({
    queryKey: ["security-audit", auditTarget?.type, auditTarget?.id],
    queryFn: () =>
      get(endpoints.securityAudit(auditTarget!.type, auditTarget!.id)),
    enabled: auditTarget !== null,
  });

  const settings = useQuery<{ force_admin_two_factor: boolean }>({
    queryKey: ["security-settings"],
    queryFn: () => get(endpoints.securitySettings),
  });
  const flagged = useQuery<FlaggedAdmin[]>({
    queryKey: ["flagged-admins"],
    queryFn: () => get(endpoints.flaggedAdmins),
  });
  const admins = useQuery<SuperAdminRow[]>({
    queryKey: ["security-super-admins"],
    queryFn: () => get(endpoints.user),
  });

  const setForce = useMutation({
    mutationFn: (value: boolean) =>
      patch(endpoints.securitySettings, { force_admin_two_factor: value }),
    onSuccess: async () => {
      messageApi?.success("Setting saved.");
      await queryClient.invalidateQueries({ queryKey: ["security-settings"] });
    },
    onError: (err) =>
      messageApi?.error(getErrorMessage(err, "The setting was not saved.")),
  });

  const resetUser = useMutation({
    mutationFn: ({
      id,
      email,
      disable,
    }: {
      id: number;
      email?: string;
      disable?: boolean;
    }) =>
      post(endpoints.resetUserTwoFactor(id), {
        ...(email ? { email } : {}),
        ...(disable ? { disable: true } : {}),
      }),
    onSuccess: async () => {
      messageApi?.success(
        "Reset. The person was notified and must confirm their email at the next sign-in.",
      );
      setFixing(null);
      form.resetFields();
      await queryClient.invalidateQueries({ queryKey: ["flagged-admins"] });
    },
    onError: (err) =>
      messageApi?.error(getErrorMessage(err, "The reset failed.")),
  });

  const resetSuperAdmin = useMutation({
    mutationFn: (id: number) =>
      post(endpoints.resetSuperAdminTwoFactor(id), {}),
    onSuccess: () =>
      messageApi?.success(
        "Reset. They must confirm their email at the next sign-in.",
      ),
    onError: (err) =>
      messageApi?.error(getErrorMessage(err, "The reset failed.")),
  });

  return (
    <>
      {setPageTitle("PosBuzz | Security")}
      <PageTitle
        title="Security"
        breadcrumbs={[{ title: "Dashboard", href: "/" }, { title: "Security" }]}
      />

      <Card
        title="Two-step login for shop Admins"
        className="mb-6!"
        loading={settings.isLoading}
      >
        <div className="flex items-center gap-3">
          <Switch
            aria-label="Force two-step login for all shop Admins"
            checked={settings.data?.force_admin_two_factor ?? true}
            loading={setForce.isPending}
            onChange={(value) => setForce.mutate(value)}
          />
          <Text>
            Require an emailed code from every shop Admin (recommended). It
            applies once the Admin has confirmed their email.
          </Text>
        </div>
      </Card>

      <Card title="Admins whose email bounced" className="mb-6!">
        <Table<FlaggedAdmin>
          rowKey={(row) => `${row.kind}-${row.id}`}
          loading={flagged.isLoading}
          dataSource={flagged.data ?? []}
          pagination={false}
          locale={{ emptyText: "No admin address has bounced." }}
          scroll={{ x: true }}
          columns={[
            { title: "Name", dataIndex: "name" },
            { title: "Email", dataIndex: "email" },
            {
              title: "Shop",
              dataIndex: "company_name",
              render: (v: string | null) => v ?? "PosBuzz",
            },
            {
              title: "Reason",
              dataIndex: "reason",
              render: (v: string) => <Tag color="red">{v}</Tag>,
            },
            {
              title: "",
              render: (_: unknown, row) =>
                row.kind === "shop_admin" ? (
                  <Space>
                    <Button size="small" onClick={() => setFixing(row)}>
                      Fix email
                    </Button>
                    <Button
                      size="small"
                      onClick={() =>
                        setAuditTarget({
                          type: "user",
                          id: row.id,
                          label: row.name,
                        })
                      }
                    >
                      Activity
                    </Button>
                  </Space>
                ) : (
                  <Text type="secondary">
                    Ask another super-admin to update this address
                  </Text>
                ),
            },
          ]}
        />
      </Card>

      <Card title="Super-admin accounts">
        <Table<SuperAdminRow>
          rowKey="id"
          loading={admins.isLoading}
          dataSource={admins.data ?? []}
          pagination={false}
          scroll={{ x: true }}
          columns={[
            { title: "Name", dataIndex: "name" },
            { title: "Email", dataIndex: "email" },
            {
              title: "",
              render: (_: unknown, row) =>
                row.id === me?.id ? (
                  <Text type="secondary">
                    Another super-admin resets your account
                  </Text>
                ) : (
                  <Space>
                    <Popconfirm
                      title="Reset their two-step login?"
                      description="They sign in with the password and confirm their email again."
                      onConfirm={() => resetSuperAdmin.mutate(row.id)}
                    >
                      <Button size="small">Reset two-step login</Button>
                    </Popconfirm>
                    <Button
                      size="small"
                      onClick={() =>
                        setAuditTarget({
                          type: "super-admin",
                          id: row.id,
                          label: row.name,
                        })
                      }
                    >
                      Activity
                    </Button>
                  </Space>
                ),
            },
          ]}
        />
      </Card>

      <Card title="Shop user by ID" className="mt-6!">
        <Space wrap>
          <InputNumber
            aria-label="Shop user ID"
            min={1}
            precision={0}
            value={lookupId}
            onChange={(v) => setLookupId(v)}
            placeholder="User ID"
          />
          <Button
            disabled={lookupId === null}
            onClick={() =>
              setAuditTarget({
                type: "user",
                id: lookupId as number,
                label: `shop user ${lookupId}`,
              })
            }
          >
            Show activity
          </Button>
          <Popconfirm
            title="Reset this user's two-step login?"
            description="They are told, and confirm their email again at the next sign-in. Their two-step switch is also turned off."
            onConfirm={() =>
              resetUser.mutate({ id: lookupId as number, disable: true })
            }
          >
            <Button disabled={lookupId === null} danger>
              Reset two-step login
            </Button>
          </Popconfirm>
        </Space>
      </Card>

      <Modal
        open={auditTarget !== null}
        title={`Security activity: ${auditTarget?.label ?? ""}`}
        onCancel={() => setAuditTarget(null)}
        footer={null}
        width={720}
        destroyOnHidden
      >
        <Table<AuditRow>
          rowKey="id"
          size="small"
          loading={audit.isLoading}
          dataSource={audit.data ?? []}
          pagination={{ pageSize: 10, hideOnSinglePage: true }}
          locale={{ emptyText: "No security events yet." }}
          scroll={{ x: true }}
          columns={[
            {
              title: "When",
              dataIndex: "created_at",
              render: (v: string) => new Date(v).toLocaleString(),
            },
            { title: "Event", dataIndex: "action" },
            { title: "By", dataIndex: "actor_type" },
            {
              title: "IP",
              dataIndex: "ip",
              render: (v: string | null) => v ?? "",
            },
          ]}
        />
      </Modal>

      <Modal
        open={fixing !== null}
        title={`Fix the email of ${fixing?.name ?? ""}`}
        onCancel={() => setFixing(null)}
        onOk={() => form.submit()}
        okText="Save and reset"
        confirmLoading={resetUser.isPending}
        destroyOnHidden
      >
        <Form
          form={form}
          layout="vertical"
          onFinish={(values: { email: string }) =>
            fixing && resetUser.mutate({ id: fixing.id, email: values.email })
          }
        >
          <Text type="secondary" className="block mb-4">
            The person is told about the change and confirms the new address
            with a code at their next sign-in.
          </Text>
          <Form.Item
            label="New email"
            name="email"
            rules={[
              {
                required: true,
                type: "email",
                message: "Enter a valid email.",
              },
            ]}
          >
            <Input type="email" />
          </Form.Item>
        </Form>
      </Modal>
    </>
  );
}
