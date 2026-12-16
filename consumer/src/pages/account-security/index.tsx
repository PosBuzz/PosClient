import { useMutation } from "@tanstack/react-query";
import { Button, Card, Form, Input, Space, Typography } from "antd";
import { patch } from "../../api/crud-api";
import { endpoints } from "../../api/endpoints";
import PageTitle from "../../components/PageTitle";
import TwoFactorSettings from "../../components/TwoFactorSettings";
import { useAuthStore } from "../../stores/authStore";
import { useMessageStore } from "../../stores/messageStore";
import { setPageTitle } from "../../utils/setPageTitle";
import { getErrorMessage } from "../../utils/api-error";

const { Text } = Typography;

function AccountSecurity() {
  const [form] = Form.useForm();
  const { messageApi } = useMessageStore();
  const { user: userData } = useAuthStore();

  const updateData = useMutation({
    mutationFn: async (data: any) =>
      await patch(endpoints.changePassword, data),
    onSuccess: () => {
      messageApi?.success("Password changed successfully!");
      form.resetFields();
    },
    onError: (err) => {
      messageApi?.error(getErrorMessage(err, "An error occurred"));
    },
  });

  const handlePasswordChange = (values: {
    old_password: string;
    new_password: string;
  }) => {
    // Replace with your API call
    updateData.mutate(values);
  };

  return (
    <>
      {setPageTitle("Account & Security")}
      <PageTitle
        title={"Account & Security"}
        breadcrumbs={[
          {
            title: "Dashboard",
            href: "/",
          },
          {
            title: "Account & Security",
          },
        ]}
      />
      <Card title="User Information" className="mb-6!">
        <Space direction="vertical" size="middle">
          <Text className="capitalize">
            <strong>Name:</strong> {userData?.name}
          </Text>
          <Text>
            <strong>Email:</strong> {userData?.email}
          </Text>
          <Text className="capitalize">
            <strong>Role:</strong> {userData?.role}
          </Text>
        </Space>
      </Card>

      <TwoFactorSettings />

      <Card title="Change Password">
        <Form form={form} layout="vertical" onFinish={handlePasswordChange}>
          <Form.Item
            label="Old Password"
            name="old_password"
            rules={[
              { required: true, message: "Please input your old password!" },
            ]}
          >
            <Input.Password />
          </Form.Item>

          <Form.Item
            label="New Password"
            name="new_password"
            rules={[
              { required: true, message: "Please input your new password!" },
              {
                min: 6,
                message: "Password must be at least 6 characters long.",
              },
            ]}
          >
            <Input.Password />
          </Form.Item>

          <Form.Item
            label="Confirm Password"
            name="confirm_password"
            dependencies={["new_password"]}
            rules={[
              { required: true, message: "Please confirm your new password!" },
              ({ getFieldValue }) => ({
                validator(_, value) {
                  if (!value || getFieldValue("new_password") === value) {
                    return Promise.resolve();
                  }
                  return Promise.reject(
                    new Error("The two passwords do not match!"),
                  );
                },
              }),
            ]}
          >
            <Input.Password />
          </Form.Item>

          <Form.Item>
            <Button
              type="primary"
              htmlType="submit"
              block
              loading={updateData.isPending}
            >
              Change Password
            </Button>
          </Form.Item>
        </Form>
      </Card>
    </>
  );
}

export default AccountSecurity;
