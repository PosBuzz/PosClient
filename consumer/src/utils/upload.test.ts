import { http, HttpResponse } from "msw";
import { afterEach, describe, expect, it, vi } from "vitest";
import { shrinkImage } from "./shrink-image";
import { endpoints } from "../api/endpoints";
import { API, fail } from "../test/msw/api";
import { server } from "../test/msw/server";
import {
  IMAGE_MAX_BYTES,
  UploadError,
  getUploadSignature,
  uploadErrorMessage,
  uploadPropsFor,
  uploadToCloudinary,
  type UploadSignature,
} from "./upload";

// The browser shrinking has its own tests (shrink-image.test.ts); here it returns the picture as it is unless a test says otherwise
vi.mock("./shrink-image", async (original) => ({
  ...(await original<typeof import("./shrink-image")>()),
  shrinkImage: vi.fn(async (picture: File) => picture),
}));

const CLOUDINARY = "https://api.cloudinary.com/v1_1/demo-cloud/image/upload";
const SIGNED: UploadSignature = {
  upload_url: CLOUDINARY,
  cloud_name: "demo-cloud",
  api_key: "123456",
  timestamp: 1796000000,
  signature: "a21ad0f63beb4de2e5575204b79ab90bffb02c10",
  folder: "consumers/7/brand",
  allowed_formats: "jpg,jpeg,png,webp",
  max_bytes: IMAGE_MAX_BYTES,
  expires_at: 1796003600,
};
const UPLOADED = {
  secure_url:
    "https://res.cloudinary.com/demo-cloud/image/upload/v1/consumers/7/brand/logo.png",
  url: "http://res.cloudinary.com/demo-cloud/image/upload/v1/consumers/7/brand/logo.png",
  public_id: "consumers/7/brand/logo",
};
const png = (bytes = 10) =>
  new File([new Uint8Array(bytes)], "logo.png", { type: "image/png" });

/** Answers the signature request and Cloudinary, recording what each received. */
function mockUploads(
  options: {
    signature?: Response;
    cloudinary?: Response;
  } = {},
) {
  const seen = {
    signatureBodies: [] as unknown[],
    cloudinaryFields: [] as Record<string, unknown>[],
  };
  server.use(
    http.post(`${API}${endpoints.uploadSignature}`, async ({ request }) => {
      seen.signatureBodies.push(await request.json());
      return options.signature ?? HttpResponse.json(SIGNED);
    }),
    http.post(CLOUDINARY, async ({ request }) => {
      const form = await request.formData();
      seen.cloudinaryFields.push(Object.fromEntries(form.entries()));
      return options.cloudinary ?? HttpResponse.json(UPLOADED);
    }),
  );
  return seen;
}

describe("signed uploads", () => {
  afterEach(() => vi.useRealTimers());

  it("[CO-UPL-001] asks the backend for a signature for the purpose, then sends the file with exactly the signed fields and no upload preset", async () => {
    const seen = mockUploads();
    const result = await uploadToCloudinary(png(), "shop_logo");

    expect(seen.signatureBodies).toEqual([{ purpose: "shop_logo" }]);
    expect(seen.cloudinaryFields).toHaveLength(1);
    const sent = seen.cloudinaryFields[0];
    expect(sent).toMatchObject({
      api_key: "123456",
      timestamp: "1796000000",
      signature: SIGNED.signature,
      folder: "consumers/7/brand",
      allowed_formats: "jpg,jpeg,png,webp",
    });
    // the file itself travels as a multipart part (jsdom reports its name as "blob")
    expect((sent.file as Blob).size).toBe(10);
    expect(sent).not.toHaveProperty("upload_preset");
    expect(result).toEqual({
      success: true,
      data: { ...UPLOADED, eager: [] },
    });
  });

  it("[CO-UPL-002] prefers an eager transformation's secure URL when Cloudinary returns one", async () => {
    mockUploads({
      cloudinary: HttpResponse.json({
        ...UPLOADED,
        eager: [{ secure_url: "https://res.cloudinary.com/eager.png" }],
      }),
    });
    const result = await uploadToCloudinary(png(), "brand_logo");
    expect(result.data.secure_url).toBe("https://res.cloudinary.com/eager.png");
  });

  it("[CO-UPL-003] a file over the server's size limit is refused before anything is sent to Cloudinary", async () => {
    const seen = mockUploads();
    const error = await uploadToCloudinary(
      png(IMAGE_MAX_BYTES + 1),
      "product_image",
    ).catch((e) => e);
    expect(error).toBeInstanceOf(UploadError);
    expect(error.message).toBe("Image must be smaller than 3MB.");
    expect(seen.cloudinaryFields).toEqual([]);
    // exactly at the limit is fine
    await expect(
      uploadToCloudinary(png(IMAGE_MAX_BYTES), "product_image"),
    ).resolves.toMatchObject({ success: true });
  });

  it("[CO-UPL-012] a big picture is made smaller first: the shrunk file is what is sent, asked to fit the server's limit, and a picture still too big after that is refused", async () => {
    const seen = mockUploads();
    const small = new File([new Uint8Array(500_000)], "photo.jpg", {
      type: "image/jpeg",
    });
    vi.mocked(shrinkImage).mockResolvedValueOnce(small);
    const big = new File([new Uint8Array(IMAGE_MAX_BYTES * 3)], "photo.jpg", {
      type: "image/jpeg",
    });
    await expect(
      uploadToCloudinary(big, "product_image"),
    ).resolves.toMatchObject({ success: true });
    expect(shrinkImage).toHaveBeenLastCalledWith(big, {
      maxBytes: IMAGE_MAX_BYTES,
    });
    expect((seen.cloudinaryFields[0].file as File).size).toBe(500_000);
    // the shrinker could not make it small enough: the same readable refusal as before
    const error = await uploadToCloudinary(big, "product_image").catch(
      (e) => e,
    );
    expect(error).toBeInstanceOf(UploadError);
    expect(error.message).toBe("Image must be smaller than 3MB.");
    expect(seen.cloudinaryFields).toHaveLength(1);
  });

  it("[CO-UPL-013] a masking document is sent as it is: only pictures are shrunk", async () => {
    mockUploads();
    vi.mocked(shrinkImage).mockClear();
    await uploadToCloudinary(png(), "masking_document");
    expect(shrinkImage).not.toHaveBeenCalled();
  });

  it("[CO-UPL-004] when the backend refuses the signature nothing goes to Cloudinary, and the user sees the server's sentence", async () => {
    const seen = mockUploads({
      signature: fail(
        403,
        "You do not have permission to upload this kind of image.",
      ),
    });
    const error = await uploadToCloudinary(png(), "product_image").catch(
      (e) => e,
    );
    expect(seen.cloudinaryFields).toEqual([]);
    expect(uploadErrorMessage(error, "Upload failed.")).toBe(
      "You do not have permission to upload this kind of image.",
    );

    mockUploads({
      signature: fail(
        503,
        "Image uploads are not set up yet. Please contact PosBuzz support.",
      ),
    });
    const unavailable = await getUploadSignature("shop_logo").catch((e) => e);
    expect(uploadErrorMessage(unavailable, "Upload failed.")).toBe(
      "Image uploads are not set up yet. Please contact PosBuzz support.",
    );
  });

  it("[CO-UPL-005] a Cloudinary refusal (bad signature, wrong format) fails with Cloudinary's reason instead of reporting success with no URL", async () => {
    mockUploads({
      cloudinary: HttpResponse.json(
        {
          error: { message: "Invalid Signature. String to sign - 'folder=x'." },
        },
        { status: 400 },
      ),
    });
    const error = await uploadToCloudinary(png(), "shop_logo").catch((e) => e);
    expect(error).toBeInstanceOf(UploadError);
    expect(error.message).toMatch(/^Invalid Signature/);

    mockUploads({ cloudinary: new HttpResponse("<html>", { status: 502 }) });
    const garbled = await uploadToCloudinary(png(), "shop_logo").catch(
      (e) => e,
    );
    expect(garbled.message).toBe(
      "The image could not be uploaded. Please try again.",
    );
  });

  it("[CO-UPL-006] a network failure to Cloudinary is a readable error", async () => {
    server.use(
      http.post(`${API}${endpoints.uploadSignature}`, () =>
        HttpResponse.json(SIGNED),
      ),
      http.post(CLOUDINARY, () => HttpResponse.error()),
    );
    const error = await uploadToCloudinary(png(), "shop_logo").catch((e) => e);
    expect(error.message).toBe(
      "The image could not be uploaded. Check your connection and try again.",
    );
  });

  it("[CO-UPL-007] the Ant Design upload props sign for their purpose, report success with the result, report errors, and stop the fake progress timer", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const seen = mockUploads();
    const onSuccess = vi.fn();
    const onError = vi.fn();
    const onProgress = vi.fn();
    const file = png();
    await uploadPropsFor("brand_logo").customRequest({
      file,
      onSuccess,
      onError,
      onProgress,
    });
    expect(seen.signatureBodies).toEqual([{ purpose: "brand_logo" }]);
    expect(onSuccess).toHaveBeenCalledWith(
      expect.objectContaining({ success: true }),
      file,
    );
    expect(onError).not.toHaveBeenCalled();
    expect(onProgress).toHaveBeenLastCalledWith({ percent: 100 });
    expect(vi.getTimerCount()).toBe(0);

    mockUploads({
      signature: fail(
        403,
        "You do not have permission to upload this kind of image.",
      ),
    });
    await uploadPropsFor("shop_logo").customRequest({
      file,
      onSuccess,
      onError,
    });
    expect(onError).toHaveBeenCalledTimes(1);
  });

  it("[CO-OS-003] website pictures ask for the site_image purpose", async () => {
    const seen = mockUploads();
    await uploadToCloudinary(png(), "site_image");
    expect(seen.signatureBodies).toEqual([{ purpose: "site_image" }]);
  });
});
