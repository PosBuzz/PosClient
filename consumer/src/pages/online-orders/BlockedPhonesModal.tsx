import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Button, Form, Input, List, Modal, Popconfirm, Typography } from "antd";
import { storeApi } from "../../api/store-api";
import { queryKeys } from "../../constants/queryKeys";
import { useMessageStore } from "../../stores/messageStore";
import { getErrorMessage } from "../../utils/api-error";

/** The phone numbers the web checkout refuses; a number blocked here gets the shop's neutral "please call the shop" answer. */
export default function BlockedPhonesModal({
  open,
  onClose,
  canEdit = true,
}: {
  open: boolean;
  onClose: () => void;
  /** Blocking and unblocking need "Manage web orders"; "View web orders" shows the list only (D-110) */
  canEdit?: boolean;
}) {
  const queryClient = useQueryClient();
  const { messageApi } = useMessageStore();
  const [form] = Form.useForm<{ phone: string; reason?: string }>();
  const key = [queryKeys.storeBlockedPhones];
  const { data = [], isLoading } = useQuery({
    queryKey: key,
    queryFn: storeApi.blockedPhones,
    enabled: open,
  });
  const [saving, setSaving] = useState(false);
  const refresh = () => queryClient.invalidateQueries({ queryKey: key });
  const block = async (values: { phone: string; reason?: string }) => {
    setSaving(true);
    try {
      await storeApi.blockPhone(values.phone, values.reason);
      form.resetFields();
      await refresh();
      messageApi?.success("Number blocked");
    } catch (error) {
      messageApi?.error(getErrorMessage(error, "Could not block that number"));
    } finally {
      setSaving(false);
    }
  };
  const unblock = async (id: number) => {
    try {
      await storeApi.unblockPhone(id);
      await refresh();
      messageApi?.success("Number unblocked");
    } catch (error) {
      messageApi?.error(
        getErrorMessage(error, "Could not unblock that number"),
      );
    }
  };

  return (
    <Modal
      title="Blocked phone numbers"
      open={open}
      onCancel={onClose}
      footer={null}
      destroyOnHidden
    >
      <Typography.Paragraph type="secondary">
        The website does not take orders from these numbers. The customer sees
        &quot;We could not place this order. Please call the shop.&quot;
        {canEdit ? "" : " You can see the list but not change it."}
      </Typography.Paragraph>
      {canEdit ? (
        <Form form={form} layout="vertical" onFinish={block}>
          <Form.Item
            name="phone"
            label="Mobile number"
            rules={[{ required: true, message: "Enter a mobile number" }]}
          >
            <Input placeholder="01XXXXXXXXX" inputMode="tel" maxLength={20} />
          </Form.Item>
          <Form.Item name="reason" label="Reason (optional)">
            <Input maxLength={200} />
          </Form.Item>
          <Button type="primary" htmlType="submit" loading={saving}>
            Block number
          </Button>
        </Form>
      ) : null}
      <List
        style={{ marginTop: 16 }}
        loading={isLoading}
        locale={{ emptyText: "No blocked numbers" }}
        dataSource={data}
        renderItem={(row) => (
          <List.Item
            actions={
              canEdit
                ? [
                    <Popconfirm
                      key="unblock"
                      title="Unblock this number?"
                      onConfirm={() => unblock(row.id)}
                    >
                      <Button type="link" size="small">
                        Unblock
                      </Button>
                    </Popconfirm>,
                  ]
                : []
            }
          >
            <List.Item.Meta
              title={row.phone}
              description={row.reason || null}
            />
          </List.Item>
        )}
      />
    </Modal>
  );
}
