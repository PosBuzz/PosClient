import { useMutation, useQueryClient } from "@tanstack/react-query";
import { DatePicker, Form, Input, InputNumber, Modal, Switch } from "antd";
import dayjs, { type Dayjs } from "dayjs";
import { useEffect } from "react";
import { put } from "../../api/http";
import { endpoints } from "../../api/endpoints";
import { useMessageStore } from "../../stores/messageStore";
import { getErrorMessage } from "../../utils/api-error";
import type { FeatureRow } from "./featureRows";

interface FormValues {
  enabled: boolean;
  limit_value: number | null;
  expires_at: Dayjs | null;
  reason: string;
}

interface Props {
  consumerId: number;
  /** The feature being edited; null = closed */
  row: FeatureRow | null;
  onClose: () => void;
}

/** Add or change a shop's override for one feature: on or off, limit, expiry and the reason. */
export default function FeatureOverrideModal({
  consumerId,
  row,
  onClose,
}: Props) {
  const [form] = Form.useForm<FormValues>();
  const { messageApi } = useMessageStore();
  const queryClient = useQueryClient();
  const enabled = Form.useWatch("enabled", form);
  const existing = row?.override ?? null;

  useEffect(() => {
    if (!row) return;
    form.setFieldsValue({
      // a new override starts "on" (an add-on, a trial, or a different limit); switching it off is a deliberate choice
      enabled: existing ? existing.enabled : true,
      limit_value: existing ? existing.limit_value : row.plan.limit,
      expires_at:
        existing?.expires_at && !existing.expired
          ? dayjs(existing.expires_at)
          : null,
      reason: existing?.reason ?? "",
    });
  }, [row, existing, form]);

  const save = useMutation({
    mutationFn: async (values: FormValues) =>
      await put(
        endpoints.consumerFeatureOverride(consumerId, row!.definition.key),
        {
          enabled: values.enabled,
          limit_value:
            values.enabled && row!.definition.limitLabel
              ? (values.limit_value ?? null)
              : null,
          expires_at: values.expires_at
            ? values.expires_at.toISOString()
            : null,
          reason: values.reason?.trim() ? values.reason.trim() : null,
        },
      ),
    onSuccess: () => {
      queryClient.invalidateQueries({
        queryKey: [endpoints.consumerFeatureOverrides(consumerId)],
      });
      messageApi?.success("Saved Successfully");
      onClose();
    },
    onError: (error) => {
      messageApi?.error(getErrorMessage(error, "Something went wrong"));
    },
  });

  if (!row) return null;
  const { definition } = row;

  return (
    <Modal
      open
      title={`${existing ? "Edit" : "Add"} override: ${definition.label}`}
      okText="Save"
      onOk={() => form.submit()}
      onCancel={onClose}
      confirmLoading={save.isPending}
      destroyOnHidden
    >
      <Form
        name="featureOverride"
        form={form}
        layout="vertical"
        onFinish={(values) => save.mutate(values)}
      >
        <Form.Item
          label="This shop has the feature"
          name="enabled"
          valuePropName="checked"
          extra="Off takes the feature away from this shop even if its plan includes it."
        >
          <Switch checkedChildren="On" unCheckedChildren="Off" />
        </Form.Item>
        {enabled && definition.limitLabel && (
          <Form.Item
            label={definition.limitLabel}
            name="limit_value"
            extra="Replaces the plan's limit for this shop. Leave empty for no limit."
          >
            <InputNumber min={0} precision={0} style={{ width: "100%" }} />
          </Form.Item>
        )}
        <Form.Item
          label="Expires (optional)"
          name="expires_at"
          extra="After this time the shop's plan decides again. Leave empty to keep the override until it is removed."
        >
          <DatePicker
            showTime={{ format: "HH:mm" }}
            format="YYYY-MM-DD HH:mm"
            style={{ width: "100%" }}
            disabledDate={(date) => date.isBefore(dayjs(), "day")}
          />
        </Form.Item>
        <Form.Item
          label="Reason"
          name="reason"
          rules={[{ max: 500, message: "Use 500 characters or fewer" }]}
          extra="Shown to other super-admins, for example 30-day trial or support exception."
        >
          <Input.TextArea rows={2} maxLength={500} />
        </Form.Item>
      </Form>
    </Modal>
  );
}
