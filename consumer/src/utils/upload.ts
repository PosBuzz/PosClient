import axiosInstance from "../api/axiosInstance";
import { endpoints } from "../api/endpoints";
import { getErrorMessage } from "./api-error";
import { shrinkImage } from "./shrink-image";

/**
 * Image uploads go straight from the browser to Cloudinary, but only with a signature the backend issues after its
 * permission check (POST /consumer/uploads/signature). The signature fixes the shop's folder, the allowed formats and
 * the timestamp, so the browser cannot upload anywhere else; there is no unsigned upload preset any more.
 */
export type UploadPurpose =
  | "shop_logo"
  | "brand_logo"
  | "product_image"
  | "masking_document"
  | "site_image";

/** Same limits as the server's answer (`max_bytes`, `allowed_formats`); checked before anything is sent. */
export const IMAGE_MAX_BYTES = 3 * 1024 * 1024;
/**
 * The biggest picture a person may choose. A phone photo of 5 to 15 MB is fine: a picture is made smaller in the browser
 * before it is sent (`shrinkImage`), and only what is still over IMAGE_MAX_BYTES afterwards is refused.
 */
export const IMAGE_PICK_MAX_BYTES = 30 * 1024 * 1024;
export const IMAGE_PICK_MAX_MB = 30;
export const IMAGE_MIME_TYPES = ["image/jpeg", "image/png", "image/webp"];

export interface UploadSignature {
  upload_url: string;
  cloud_name: string;
  api_key: string;
  timestamp: number;
  signature: string;
  folder: string;
  allowed_formats: string;
  max_bytes: number;
  expires_at: number;
}

/** A failure whose message is already written for the user. */
export class UploadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UploadError";
  }
}

export const uploadErrorMessage = (error: unknown, fallback: string) =>
  error instanceof UploadError
    ? error.message
    : getErrorMessage(error, fallback);

export async function getUploadSignature(
  purpose: UploadPurpose,
): Promise<UploadSignature> {
  const response = await axiosInstance.post(endpoints.uploadSignature, {
    purpose,
  });
  return response.data as UploadSignature;
}

export interface UploadResult {
  success: true;
  data: {
    secure_url: string;
    url: string;
    public_id: string;
    eager: unknown[];
    /** What Cloudinary says about the stored picture; the Online Store records them */
    width?: number;
    height?: number;
    bytes?: number;
    format?: string;
  };
}

/** Signs the upload with the backend, then sends the file to Cloudinary with exactly the signed fields. */
export const uploadToCloudinary = async (
  file: File | Blob,
  purpose: UploadPurpose,
): Promise<UploadResult> => {
  const signed = await getUploadSignature(purpose);
  const limit = Math.min(signed.max_bytes, IMAGE_MAX_BYTES);
  // A big picture is made smaller first (not a document, which is sent as it is)
  if (purpose !== "masking_document" && file instanceof File) {
    file = await shrinkImage(file, { maxBytes: limit });
  }
  if (file.size > limit) {
    throw new UploadError(
      `Image must be smaller than ${Math.round(signed.max_bytes / 1024 / 1024)}MB.`,
    );
  }

  const formData = new FormData();
  formData.append("file", file);
  formData.append("api_key", signed.api_key);
  formData.append("timestamp", String(signed.timestamp));
  formData.append("signature", signed.signature);
  formData.append("folder", signed.folder);
  formData.append("allowed_formats", signed.allowed_formats);

  let response: Response;
  try {
    response = await fetch(signed.upload_url, {
      method: "POST",
      body: formData,
    });
  } catch {
    throw new UploadError(
      "The image could not be uploaded. Check your connection and try again.",
    );
  }
  const result = await response.json().catch(() => null);
  if (!response.ok || !result?.secure_url) {
    throw new UploadError(
      typeof result?.error?.message === "string" && result.error.message
        ? result.error.message
        : "The image could not be uploaded. Please try again.",
    );
  }

  // Check if eager transformations exist and use the first one's secure_url if available
  const eagerSecureUrl =
    result.eager && result.eager.length > 0 ? result.eager[0].secure_url : null;
  return {
    success: true,
    data: {
      secure_url: eagerSecureUrl || result.secure_url, // Prefer eager URL if available
      url: result.url,
      public_id: result.public_id,
      eager: result.eager || [],
      width: result.width,
      height: result.height,
      bytes: result.bytes,
      format: result.format,
    },
  };
};

export const getImageUrlForCloudinaryImage = (formValues, fileInputName) => {
  if (formValues[fileInputName] && Array.isArray(formValues[fileInputName])) {
    const file = formValues[fileInputName][0];
    if (
      file &&
      file.status === "done" &&
      file.response &&
      file.response.success &&
      file.response?.data?.secure_url
    ) {
      return file.response?.data?.secure_url;
    } else if (
      file &&
      file.status === "done" &&
      file.response &&
      file.response.success &&
      file.response?.data?.url
    ) {
      return file.response?.data?.url;
    } else if (file && file.thumbUrl) {
      return file.thumbUrl;
    }
  }

  return null;
};

export const getImageUrlForCloudinaryImageMultiple = (
  formValues,
  fileInputName,
) => {
  if (formValues[fileInputName] && Array.isArray(formValues[fileInputName])) {
    // Map over all files and extract the URL or thumbUrl
    const urls = formValues[fileInputName]
      .map((file) => {
        if (
          file &&
          file.status === "done" &&
          file.response &&
          file.response.success &&
          file.response?.data?.secure_url
        ) {
          return file.response?.data?.secure_url;
        } else if (
          file &&
          file.status === "done" &&
          file.response &&
          file.response.success &&
          file.response?.data?.url
        ) {
          return file.response?.data?.url;
        } else if (file && file.thumbUrl) {
          return file.thumbUrl;
        }
        return undefined; // Explicitly return undefined if no valid URL or thumbUrl
      })
      .filter((url) => url !== undefined); // Filter out undefined values

    return urls.length > 0 ? urls : null; // Return the array of URLs or null if no URLs
  }

  return null;
};

// Custom upload props for the Ant Design Upload component: signed direct upload to Cloudinary for one purpose
export const uploadPropsFor = (purpose: UploadPurpose) => ({
  customRequest: async (options: any) => {
    const { file, onSuccess, onError, onProgress } = options;
    // Simulated progress for the spinner; cleared whatever happens
    const progressInterval = onProgress
      ? setInterval(() => onProgress({ percent: Math.random() * 100 }), 1000)
      : undefined;
    try {
      const result = await uploadToCloudinary(file, purpose);
      onProgress?.({ percent: 100 });
      onSuccess?.(result, file);
    } catch (error) {
      onError?.(error);
    } finally {
      if (progressInterval) clearInterval(progressInterval);
    }
  },
});
