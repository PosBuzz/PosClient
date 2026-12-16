/* eslint-disable */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, Button, Drawer, Form, Input } from "antd";
import { useEffect, useMemo } from "react";
import { get, patch, post } from "../../api/crud-api";
import { endpoints } from "../../api/endpoints";
import { useMessageStore } from "../../stores/messageStore";
import { queryKeys, queryStaleTimeMap } from "../../constants/queryKeys";
import { Permissions } from "../../constants/permissions";
import { getErrorMessage } from "../../utils/api-error";
import PermissionGroups from "../../components/PermissionGroups";
import {
  findMissing,
  requirementError,
  type DepOption,
} from "../../utils/permission-requirements";

const permissionGuide = {
  [Permissions.profile]: {
    title: "Profile",
    summary:
      "Lets users access their own profile and password/security actions.",
    gives: ["Personal profile", "Change password"],
  },
  [Permissions.companyProfile]: {
    title: "Company Profile",
    summary: "Lets users view and update company/business profile information.",
    gives: ["Company profile settings"],
  },
  [Permissions.users]: {
    title: "Users & Roles",
    summary:
      "Lets users manage staff accounts and roles. This is an admin-level permission.",
    gives: ["Users page", "Roles page", "Create and update roles"],
  },
  [Permissions.branches]: {
    title: "Branches",
    summary: "Lets users manage branches and branch-related setup.",
    gives: ["Branch list", "Add/edit branches", "Branch details"],
  },
  [Permissions.add_product]: {
    title: "Add Product",
    summary: "Lets users create products and supporting product setup records.",
    gives: [
      "Add product",
      "Barcode printing",
      "Categories, brands, tags, and units setup",
    ],
  },
  [Permissions.view_product]: {
    title: "View Product",
    summary:
      "Lets users view product catalog, product details, and product sales stats.",
    gives: ["Product list", "Product details", "Variant sales stats"],
  },
  [Permissions.edit_product]: {
    title: "Edit Product",
    summary: "Lets users update product records and product setup data.",
    gives: ["Edit products", "Categories, brands, tags, and units setup"],
  },
  [Permissions.delete_product]: {
    title: "Delete Product",
    summary: "Lets users delete products and deletable product setup records.",
    gives: ["Delete product", "Delete selected brands/units where allowed"],
  },
  [Permissions.product_audit]: {
    title: "Product Audit",
    summary: "Lets users review product audit/history records.",
    gives: ["Product audit page"],
  },
  [Permissions.inventory_batches]: {
    title: "Inventory",
    summary:
      "Lets users manage stock batches, stock reports, vendors from inventory, and purchase payments.",
    gives: [
      "Add/view inventory",
      "Stock by variant",
      "Low/expiring stock",
      "Purchase payments",
    ],
  },
  [Permissions.inventory_transfer]: {
    title: "Inventory Transfer",
    summary: "Lets users move inventory between branches or locations.",
    gives: ["Add transfer", "View transfer records"],
  },
  [Permissions.inventory_adjustment]: {
    title: "Inventory Adjustment",
    summary:
      "Lets users adjust stock counts for correction, loss, or reconciliation.",
    gives: ["Add adjustment", "View adjustment records"],
  },
  [Permissions.vendors]: {
    title: "Vendors",
    summary: "Lets users create and manage vendor/supplier records.",
    gives: ["Vendor list", "Add/edit vendors"],
  },
  [Permissions.sales]: {
    title: "Sales",
    summary:
      "Lets users run the POS sales workflow and related sales operations.",
    gives: [
      "New/view sales",
      "Returns",
      "Due payments",
      "Promotions",
      "Sales targets and stats",
    ],
  },
  [Permissions.quotations]: {
    title: "Quotations",
    summary: "Lets users create, view, update, and convert quotations.",
    gives: ["New quotation", "View quotations", "Quotation actions"],
  },
  [Permissions.customers]: {
    title: "Customers",
    summary:
      "Lets users manage customers, reward points, and customer reward data.",
    gives: ["Customers page", "Reward points"],
  },
  [Permissions.receipt_settings]: {
    title: "Receipt & Printer Settings",
    summary:
      "Lets users configure receipt templates and printer/PDF receipt settings.",
    gives: ["Printer settings", "Receipt settings"],
  },
  [Permissions.business_insights]: {
    title: "Business Insights",
    summary:
      "Lets users see how the business is doing: sales figures, targets, costs and reports.",
    gives: [
      "Dashboard figures and charts",
      "Products > Sales Stats",
      "Sales > Sales Target and User Sales Stats",
      "Operational Costs",
      "Business Report",
    ],
  },
  [Permissions.support]: {
    title: "Support",
    summary:
      "Lets users raise support tickets with PosBuzz and follow the conversation.",
    gives: ["Support page", "Create tickets", "Reply to and close tickets"],
  },
};

/** Readable name of a permission: the server label if it has one, else the POS guide title, else a tidied key. */
export const formatPermissionLabel = (
  permission: string,
  label?: string | null,
) =>
  label ||
  permissionGuide[permission]?.title ||
  permission
    ?.replace(/_/g, " ")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/\b\w/g, (char) => char.toUpperCase());

// @ts-ignore
export default function DrawerForm({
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
    mutationFn: async (data) => await post(endpoints.role, data),
    onSuccess: (_response) => {
      queryClient.invalidateQueries({ queryKey: [queryKeys.roles] });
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
      await patch(endpoints.updateRole(data.id), data),
    onSuccess: (_response) => {
      queryClient.invalidateQueries({ queryKey: [queryKeys.roles] });
      messageApi?.success("Updated Successfully");
      form.resetFields();
      onSubmitSuccess(true);
    },
    onError: (error) => {
      messageApi?.error(getErrorMessage(error, "Something went wrong"));
    },
  });

  const { data: permissionOptions } = useQuery({
    queryKey: [queryKeys.planPermissions],
    queryFn: () => get(endpoints.planPermissions),
    staleTime: queryStaleTimeMap[queryKeys.planPermissions],
  });

  const depOptions: DepOption[] = useMemo(
    () =>
      (permissionOptions || []).map((o: any) => ({
        id: o.value,
        action: o.action,
        title: o.title || o.action,
        requires: o.requires,
      })),
    [permissionOptions],
  );
  // A role saved before the dependency rules (D-130) may lack some: it is not changed, but saving it asks for them
  const legacyMissing = useMemo(
    () =>
      isEditing && editedItem && !editedItem.is_admin
        ? findMissing(
            depOptions,
            (editedItem.permissions ?? []).map((p: any) => p.permission_id),
          )
        : [],
    [isEditing, editedItem, depOptions],
  );

  const onFinish = async (formValues: any) => {
    const payload = {
      name: formValues.name,
      permission_ids: formValues.permission_ids,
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
    if (!open) return;
    if (isEditing && editedItem) {
      form.setFieldsValue({
        name: editedItem.name,
        permission_ids: editedItem.permissions?.map(
          (p: any) => p.permission_id,
        ),
      });
    } else {
      form.resetFields();
    }
  }, [open, isEditing, editedItem, form]);

  return (
    <>
      <Drawer
        title={isEditing ? "Update Role" : "Add Role"}
        onClose={onClose}
        width="min(760px, 100vw)"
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
          autoComplete="off"
        >
          {legacyMissing.length ? (
            <Alert
              type="warning"
              showIcon
              style={{ marginBottom: 16 }}
              data-testid="legacy-role-warning"
              message="This role was saved before permissions had to come with what they need"
              description="Nothing was changed. To save it, add the permissions flagged below or untick the ones that need them."
            />
          ) : null}
          <Form.Item
            label="Name"
            name="name"
            rules={[{ required: true, message: "This field is required" }]}
          >
            <Input />
          </Form.Item>

          <Form.Item
            label="Permissions"
            name="permission_ids"
            labelCol={{ span: 24 }}
            wrapperCol={{ span: 24 }}
            labelAlign="left"
            rules={[
              {
                required: true,
                message: "This field is required",
              },
              {
                // The server refuses the same (D-130); the sentence says what is missing and why
                validator: (_: unknown, ids: number[] | undefined) => {
                  if (isEditing && editedItem?.is_admin)
                    return Promise.resolve();
                  const error = requirementError(
                    findMissing(depOptions, ids ?? []),
                  );
                  return error
                    ? Promise.reject(new Error(error))
                    : Promise.resolve();
                },
              },
            ]}
          >
            <PermissionGroups
              skipRequirements={Boolean(isEditing && editedItem?.is_admin)}
              options={permissionOptions || []}
              extra={(option) => permissionGuide[option.action] ?? null}
            />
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
