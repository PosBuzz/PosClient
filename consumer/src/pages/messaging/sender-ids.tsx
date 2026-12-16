import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, Button, Card, Form, Input, Modal, Table, Tag } from "antd";
import { useState } from "react";
import { smsApi } from "../../api/sms-api";
import LowBalanceBanner from "../../components/LowBalanceBanner";
import PageTitle from "../../components/PageTitle";
import { Permissions } from "../../constants/permissions";
import { queryKeys, queryStaleTimeMap } from "../../constants/queryKeys";
import { useAuthStore } from "../../stores/authStore";
import { useMessageStore } from "../../stores/messageStore";
import { getErrorMessage } from "../../utils/api-error";
import { setPageTitle } from "../../utils/setPageTitle";
import { uploadErrorMessage, uploadToCloudinary } from "../../utils/upload";
import { formatPoisha } from "../../utils/sms-money";
import type {
  MaskingDocumentKind,
  MaskingRequest,
  SmsSenderId,
} from "../../types/sms.types";

export const DOCUMENTS: { kind: MaskingDocumentKind; label: string }[] = [
  { kind: "TRADE_LICENCE", label: "Trade licence" },
  { kind: "NID_PASSPORT", label: "NID or passport of the signatory" },
  { kind: "BIN_TIN", label: "BIN or TIN" },
  { kind: "SIGNED_FORM", label: "Signed form" },
];

const STATUS_TEXT: Record<string, string> = {
  SUBMITTED: "Sent to PosBuzz",
  FORWARDED: "Sent to the operator",
  APPROVED: "Approved",
  REJECTED: "Rejected",
  CANCELLED: "Cancelled",
};

type Uploaded = { url: string; public_id: string; name: string };

function MaskingRequestModal({ onClose }: { onClose: () => void }) {
  const queryClient = useQueryClient();
  const { messageApi } = useMessageStore();
  const [form] = Form.useForm();
  const [docs, setDocs] = useState<
    Partial<Record<MaskingDocumentKind, Uploaded>>
  >({});
  const [busy, setBusy] = useState<MaskingDocumentKind | null>(null);
  const [docError, setDocError] = useState<string | null>(null);

  const submit = useMutation({
    mutationFn: smsApi.submitMasking,
    onSuccess: () => {
      messageApi?.success(
        "Request sent. PosBuzz will submit it to the operator.",
      );
      queryClient.invalidateQueries({
        queryKey: [queryKeys.smsMaskingRequests],
      });
      onClose();
    },
  });

  const upload = async (kind: MaskingDocumentKind, file: File | undefined) => {
    if (!file) return;
    setBusy(kind);
    setDocError(null);
    try {
      const result = await uploadToCloudinary(file, "masking_document");
      setDocs((d) => ({
        ...d,
        [kind]: {
          url: result.data.secure_url,
          public_id: result.data.public_id,
          name: file.name,
        },
      }));
    } catch (error) {
      setDocError(uploadErrorMessage(error, "The file could not be uploaded."));
    } finally {
      setBusy(null);
    }
  };

  const ready = DOCUMENTS.every((d) => docs[d.kind]);
  return (
    <Modal
      open
      title="Request a brand name sender ID"
      onCancel={onClose}
      onOk={() => form.submit()}
      okText="Send request"
      okButtonProps={{ disabled: !ready, loading: submit.isPending }}
    >
      <Form
        form={form}
        layout="vertical"
        onFinish={(values: { brand_name: string; note?: string }) =>
          submit.mutate({
            brand_name: values.brand_name.trim(),
            note: values.note?.trim() || undefined,
            documents: DOCUMENTS.map((d) => ({
              kind: d.kind,
              url: docs[d.kind]!.url,
              public_id: docs[d.kind]!.public_id,
            })),
          })
        }
      >
        <Form.Item
          label="Brand name"
          name="brand_name"
          rules={[{ required: true, message: "Enter the brand name" }]}
        >
          <Input maxLength={30} />
        </Form.Item>
        <Form.Item label="Note" name="note">
          <Input.TextArea rows={2} maxLength={500} />
        </Form.Item>
        {DOCUMENTS.map((d) => (
          <Form.Item key={d.kind} label={d.label}>
            <input
              type="file"
              aria-label={d.label}
              accept="image/jpeg,image/png,image/webp"
              disabled={busy === d.kind}
              onChange={(e) => upload(d.kind, e.target.files?.[0])}
            />
            {docs[d.kind] ? <div>Uploaded: {docs[d.kind]!.name}</div> : null}
          </Form.Item>
        ))}
        {docError ? (
          <Alert type="error" role="alert" message={docError} />
        ) : null}
        {submit.isError ? (
          <Alert
            type="error"
            role="alert"
            message={getErrorMessage(
              submit.error,
              "The request could not be sent.",
            )}
          />
        ) : null}
      </Form>
    </Modal>
  );
}

/** Messaging → Sender IDs: the IDs assigned to the shop and the brand-name (masked) requests. */
export default function SenderIds() {
  const queryClient = useQueryClient();
  const { messageApi } = useMessageStore();
  const canRequest = useAuthStore((s) =>
    s.user?.permissions?.includes(Permissions.messaging_settings),
  );
  const [open, setOpen] = useState(false);
  const senders = useQuery({
    queryKey: [queryKeys.smsSenderIds],
    queryFn: smsApi.senderIds,
    staleTime: queryStaleTimeMap[queryKeys.smsSenderIds],
  });
  const requests = useQuery({
    queryKey: [queryKeys.smsMaskingRequests],
    queryFn: smsApi.maskingRequests,
    staleTime: queryStaleTimeMap[queryKeys.smsMaskingRequests],
  });
  const cancel = useMutation({
    mutationFn: smsApi.cancelMasking,
    onSuccess: () => {
      messageApi?.success("Request cancelled.");
      queryClient.invalidateQueries({
        queryKey: [queryKeys.smsMaskingRequests],
      });
    },
    onError: (error) =>
      messageApi?.error(
        getErrorMessage(error, "Could not cancel the request."),
      ),
  });

  return (
    <>
      {setPageTitle("Sender IDs")}
      <PageTitle
        title="Sender IDs"
        breadcrumbs={[
          { title: "Dashboard", href: "/" },
          { title: "Sender IDs" },
        ]}
      />
      <LowBalanceBanner />
      <Card title="Your sender IDs" className="mb-4!">
        <Table<SmsSenderId>
          size="small"
          rowKey="id"
          loading={senders.isLoading}
          pagination={false}
          dataSource={(senders.data ?? []).filter((s) => s.assigned)}
          locale={{ emptyText: "No sender ID is assigned yet. Ask support." }}
          columns={[
            { title: "Sender", dataIndex: "sender" },
            {
              title: "Type",
              dataIndex: "masked",
              render: (v: boolean) => (v ? "Brand name" : "Number"),
            },
            {
              title: "Default for",
              render: (_: unknown, s) => (
                <>
                  {s.defaultTransactional ? <Tag>Transactional</Tag> : null}
                  {s.defaultPromotional ? <Tag>Promotional</Tag> : null}
                </>
              ),
            },
          ]}
        />
      </Card>
      <Card
        title="Brand name requests"
        extra={
          canRequest ? (
            <Button type="primary" onClick={() => setOpen(true)}>
              Request a brand name
            </Button>
          ) : null
        }
      >
        <Table<MaskingRequest>
          size="small"
          rowKey="id"
          loading={requests.isLoading}
          pagination={false}
          scroll={{ x: true }}
          dataSource={requests.data ?? []}
          locale={{ emptyText: "No requests yet" }}
          columns={[
            { title: "Brand", dataIndex: "brandName" },
            {
              title: "Status",
              dataIndex: "status",
              render: (s: string, r) => (
                <>
                  {STATUS_TEXT[s] ?? s}
                  {r.rejectReason ? `: ${r.rejectReason}` : ""}
                </>
              ),
            },
            {
              title: "Setup fee",
              dataIndex: "feePoisha",
              render: (v: number) => formatPoisha(v),
            },
            {
              title: "",
              render: (_: unknown, r) =>
                canRequest &&
                (r.status === "SUBMITTED" || r.status === "FORWARDED") ? (
                  <Button
                    size="small"
                    aria-label={`Cancel ${r.brandName}`}
                    onClick={() => cancel.mutate(r.id)}
                  >
                    Cancel
                  </Button>
                ) : null,
            },
          ]}
        />
      </Card>
      {open ? <MaskingRequestModal onClose={() => setOpen(false)} /> : null}
    </>
  );
}
