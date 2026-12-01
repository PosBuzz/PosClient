import { PictureOutlined } from "@ant-design/icons";
import { Button, Space, Typography, Upload } from "antd";
import { useState } from "react";
import { storeApi } from "../api/store-api";
import { useMessageStore } from "../stores/messageStore";
import { getErrorMessage } from "../utils/api-error";
import type { UploadedSiteImage } from "../types/store.types";
import {
  IMAGE_MIME_TYPES,
  IMAGE_PICK_MAX_BYTES,
  IMAGE_PICK_MAX_MB,
  UploadError,
} from "../utils/upload";
import { RECOMMENDED_PRODUCT_PICTURE } from "../utils/shrink-image";

interface Props {
  label: string;
  /** The picture shown now */
  url?: string | null;
  kind?: "PRODUCT" | "CATEGORY" | "SITE";
  disabled?: boolean;
  onPicked: (image: UploadedSiteImage) => void;
  onClear?: () => void;
}

/** One website picture: signed upload to Cloudinary, then recorded for the shop (Online Store pictures). */
export default function SiteImagePicker({
  label,
  url,
  kind = "SITE",
  disabled,
  onPicked,
  onClear,
}: Props) {
  const { messageApi } = useMessageStore();
  const [busy, setBusy] = useState(false);

  const pick = async (file: File) => {
    if (!IMAGE_MIME_TYPES.includes(file.type)) {
      messageApi?.error("You can only upload JPG, PNG or WEBP images.");
      return;
    }
    // A big photo is fine: it is made smaller before it is sent
    if (file.size > IMAGE_PICK_MAX_BYTES) {
      messageApi?.error(`Image must be smaller than ${IMAGE_PICK_MAX_MB}MB.`);
      return;
    }
    setBusy(true);
    try {
      onPicked(await storeApi.uploadImage(file, kind));
    } catch (error) {
      messageApi?.error(
        error instanceof UploadError
          ? error.message
          : getErrorMessage(error, "The picture could not be added."),
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <Space align="center" wrap>
      {url ? (
        <img
          src={url}
          alt={label}
          style={{ width: 64, height: 64, objectFit: "cover", borderRadius: 6 }}
        />
      ) : (
        <PictureOutlined style={{ fontSize: 32, opacity: 0.4 }} />
      )}
      <Upload
        accept=".jpg,.jpeg,.png,.webp"
        showUploadList={false}
        disabled={disabled || busy}
        beforeUpload={(file) => {
          void pick(file);
          return false;
        }}
      >
        <Button
          disabled={disabled}
          loading={busy}
          aria-label={`Choose ${label}`}
        >
          {url ? "Change" : "Choose"} picture
        </Button>
      </Upload>
      {url && onClear && !disabled ? (
        <Button type="link" onClick={onClear} aria-label={`Remove ${label}`}>
          Remove
        </Button>
      ) : null}
      {kind === "PRODUCT" ? (
        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
          Best size: {RECOMMENDED_PRODUCT_PICTURE}. Big photos are made smaller
          automatically before they are sent.
        </Typography.Text>
      ) : null}
    </Space>
  );
}
