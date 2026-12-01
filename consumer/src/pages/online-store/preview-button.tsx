import { useMutation } from "@tanstack/react-query";
import { Button, Modal, Space, Typography } from "antd";
import { useState } from "react";
import { storeApi } from "../../api/store-api";
import { useMessageStore } from "../../stores/messageStore";
import { getErrorMessage } from "../../utils/api-error";
import { storefrontOrigin } from "../../utils/storefront-url";

/**
 * "Preview" (PLAN 7 and 11): makes a link that shows the saved draft on the real website. The link is shown once, so it
 * is offered in a window of its own; making another one stops the old one.
 */
export default function PreviewButton({
  beforeCreate,
  disabled,
}: {
  /** Saves unsaved edits first, so the preview shows what is on screen */
  beforeCreate?: () => Promise<void>;
  disabled?: boolean;
}) {
  const { messageApi } = useMessageStore();
  const [link, setLink] = useState<string | null>(null);
  const create = useMutation({
    mutationFn: async () => {
      if (beforeCreate) await beforeCreate();
      return storeApi.createPreviewLink();
    },
    onSuccess: ({ token, host }) => {
      if (!host) {
        messageApi?.error("Your website has no address yet.");
        return;
      }
      setLink(`${storefrontOrigin(host)}/?preview=${token}`);
    },
    onError: (error) =>
      messageApi?.error(
        getErrorMessage(error, "The preview could not be made."),
      ),
  });
  const revoke = useMutation({
    mutationFn: storeApi.revokePreviewLink,
    onSuccess: () => {
      setLink(null);
      messageApi?.success("The preview link no longer works.");
    },
    onError: (error) =>
      messageApi?.error(
        getErrorMessage(error, "The link could not be switched off."),
      ),
  });

  return (
    <>
      <Button
        disabled={disabled}
        loading={create.isPending}
        onClick={() => create.mutate()}
      >
        Preview
      </Button>
      <Modal
        title="Preview your website"
        open={link !== null}
        onCancel={() => setLink(null)}
        footer={
          <Space wrap>
            <Button
              danger
              loading={revoke.isPending}
              onClick={() => revoke.mutate()}
            >
              Switch off this link
            </Button>
            <Button
              type="primary"
              href={link ?? undefined}
              target="_blank"
              rel="noreferrer"
            >
              Open preview
            </Button>
          </Space>
        }
      >
        <p>
          This link shows your saved changes before you publish them. Anyone who
          has it can see them, until you switch it off or make a new one.
        </p>
        <Typography.Text copyable code className="break-all">
          {link ?? ""}
        </Typography.Text>
      </Modal>
    </>
  );
}
