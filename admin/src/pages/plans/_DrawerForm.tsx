/* eslint-disable */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button, Drawer, Form, Input } from "antd";
import { useEffect, useMemo } from "react";
import { get, patch, post } from "../../api/http";
import { endpoints } from "../../api/endpoints";
import PermissionGroups, {
  type PermissionRow,
} from "../../components/PermissionGroups";
import { permissionAvailable } from "../../utils/permission-features";
import { useMessageStore } from "../../stores/messageStore";
import { getErrorMessage } from "../../utils/api-error";
import FeaturesInput, {
  type FeatureDefinition,
  type PlanFeatureValue,
} from "./_FeaturesInput";

// @ts-ignore
export default function DrawerForm({
  model,
  onClose,
  open,
  onSubmitSuccess,
  isEditing,
  editedItem,
  // ...props
}) {
  const [form] = Form.useForm();
  const { messageApi } = useMessageStore();
  const queryClient = useQueryClient();

  const createData = useMutation({
    mutationFn: async (data) => await post(endpoints.plan, data),
    onSuccess: (_response) => {
      queryClient.invalidateQueries({ queryKey: [`all-${model}`] });
      messageApi?.success("Saved Successfully");
      form.resetFields();
      onSubmitSuccess();
    },
    onError: (error) => {
      messageApi?.error(getErrorMessage(error, "Something went wrong"));
    },
  });

  const updateData = useMutation({
    mutationFn: async (data: any) =>
      await patch(`${endpoints.plan}/${data.id}`, data),
    onSuccess: (_response) => {
      queryClient.invalidateQueries({ queryKey: [`all-${model}`] });
      messageApi?.success("Updated Successfully");
      form.resetFields();
      onSubmitSuccess(true);
    },
    onError: (error) => {
      messageApi?.error(getErrorMessage(error, "Something went wrong"));
    },
  });

  const { data: permissionRows } = useQuery<PermissionRow[]>({
    queryKey: [`${endpoints.plan}/permissions`],
    queryFn: () => get(`${endpoints.plan}/permissions`),
  });
  const { data: featureDefinitions } = useQuery<FeatureDefinition[]>({
    queryKey: [`${endpoints.plan}/features`],
    queryFn: () => get(`${endpoints.plan}/features`),
  });

  // A permission that needs a feature is offered only while the plan includes that feature
  const features: PlanFeatureValue[] = Form.useWatch("features", form) ?? [];
  const featureKeys = features.map((f) => f.key).join("|");
  const visiblePermissions = useMemo(
    () =>
      (permissionRows ?? []).filter((p) =>
        permissionAvailable(p, featureKeys.split("|")),
      ),
    [permissionRows, featureKeys],
  );

  const onFinish = async (formValues: any) => {
    const payload = {
      name: formValues.name,
      price: +formValues.price,
      // Blank = unlimited products on this plan
      max_products:
        formValues.max_products === undefined ||
        formValues.max_products === null ||
        formValues.max_products === ""
          ? null
          : +formValues.max_products,
      permission_ids: formValues.permission_ids ?? [],
      features: (formValues.features ?? []).map((f: PlanFeatureValue) => ({
        key: f.key,
        limit: f.limit ?? null,
      })),
    };

    if (isEditing && editedItem) {
      return updateData.mutate({
        ...payload,
        id: editedItem.id,
      });
    }

    // @ts-ignore
    createData.mutate(payload);
  };

  const onFinishFailed = (errorInfo: any) => {
    console.log("Failed:", errorInfo);
  };

  useEffect(() => {
    if (isEditing && editedItem) {
      form.setFieldsValue({
        name: editedItem.name,
        price: editedItem.price,
        max_products: editedItem.max_products ?? undefined,
        permission_ids: editedItem.permissions?.map(
          (p: any) => p.permission_id,
        ),
        features: (editedItem.features ?? []).map((f: any) => ({
          key: f.feature_key,
          limit: f.limit_value ?? null,
        })),
      });
    } else {
      form.resetFields();
    }
  }, [isEditing, editedItem, form]);

  return (
    <>
      <Drawer
        title={isEditing ? "Update Plan" : "Add Plan"}
        onClose={onClose}
        width="min(720px, 100vw)"
        open={open}
        style={{ maxHeight: "100vh", overflowY: "auto" }} // Adjusting drawer max height
      >
        <Form
          form={form}
          name="basic"
          labelCol={{ span: 8 }} // Adjust column width for better alignment
          wrapperCol={{ span: 16 }}
          labelAlign="right" // Right-align the labels
          onFinish={onFinish}
          onFinishFailed={onFinishFailed}
          onValuesChange={(changed) => {
            // Turning a feature off takes its permissions out of the selection (the server refuses them otherwise)
            if (!changed.features || !permissionRows) return;
            const on = new Set(
              (changed.features as PlanFeatureValue[]).map((f) => f.key),
            );
            const allowed = new Set(
              permissionRows
                .filter((p) => permissionAvailable(p, on))
                .map((p) => p.id),
            );
            const current: number[] =
              form.getFieldValue("permission_ids") ?? [];
            if (current.some((id) => !allowed.has(id))) {
              form.setFieldValue(
                "permission_ids",
                current.filter((id) => allowed.has(id)),
              );
            }
          }}
          autoComplete="off"
        >
          <Form.Item
            label="Name"
            name="name"
            rules={[{ required: true, message: "This field is required" }]}
          >
            <Input />
          </Form.Item>

          <Form.Item
            label="Price"
            name="price"
            rules={[
              {
                required: true,
                message: "This field is required",
              },
            ]}
          >
            <Input type="number" />
          </Form.Item>

          <Form.Item
            label="Max Products"
            name="max_products"
            tooltip="Maximum number of products a consumer on this plan can create. Leave blank for unlimited."
            rules={[
              {
                validator: (_, value) =>
                  value === undefined ||
                  value === null ||
                  value === "" ||
                  +value >= 1
                    ? Promise.resolve()
                    : Promise.reject(new Error("Must be at least 1")),
              },
            ]}
          >
            <Input type="number" min={1} placeholder="Unlimited" />
          </Form.Item>

          <Form.Item
            label="Features"
            name="features"
            labelCol={{ span: 24 }}
            wrapperCol={{ span: 24 }}
            labelAlign="left"
            tooltip="What this plan includes beyond the basics. Limits left blank are unlimited."
          >
            <FeaturesInput definitions={featureDefinitions ?? []} />
          </Form.Item>

          <Form.Item
            label="Permissions"
            name="permission_ids"
            labelCol={{ span: 24 }}
            wrapperCol={{ span: 24 }}
            labelAlign="left"
            tooltip="Permissions for features the plan does not include are hidden."
            rules={[
              {
                required: true,
                message: "This field is required",
              },
            ]}
          >
            <PermissionGroups options={visiblePermissions} />
          </Form.Item>

          <Form.Item wrapperCol={{ offset: 8, span: 16 }}>
            <Button
              type="primary"
              htmlType="submit"
              loading={updateData.isPending || createData.isPending}
            >
              Save
            </Button>
          </Form.Item>
        </Form>
      </Drawer>
    </>
  );
}
