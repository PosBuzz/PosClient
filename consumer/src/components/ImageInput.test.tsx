import { fireEvent, screen, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { describe, expect, it, vi } from "vitest";
import { endpoints } from "../api/endpoints";
import { API, fail } from "../test/msw/api";
import { server } from "../test/msw/server";
import { renderWithProviders } from "../test/render";
import { shrinkImage } from "../utils/shrink-image";
import ImageInput from "./ImageInput";

// The browser shrinking has its own tests (utils/shrink-image.test.ts); here a stand-in that returns the picture as it is
// unless a test says otherwise
vi.mock("../utils/shrink-image", async (original) => ({
  ...(await original<typeof import("../utils/shrink-image")>()),
  shrinkImage: vi.fn(async (picture: File) => picture),
}));

const CLOUDINARY = "https://api.cloudinary.com/v1_1/demo-cloud/image/upload";
const SIGNED = {
  upload_url: CLOUDINARY,
  cloud_name: "demo-cloud",
  api_key: "123456",
  timestamp: 1796000000,
  signature: "sig",
  folder: "consumers/7/products",
  allowed_formats: "jpg,jpeg,png,webp",
  max_bytes: 3 * 1024 * 1024,
  expires_at: 1796003600,
};
const file = (name: string, type: string, bytes = 10) =>
  new File([new Uint8Array(bytes)], name, { type });

function track() {
  const calls = { signature: [] as unknown[], cloudinary: 0 };
  server.use(
    http.post(`${API}${endpoints.uploadSignature}`, async ({ request }) => {
      calls.signature.push(await request.json());
      return HttpResponse.json(SIGNED);
    }),
    http.post(CLOUDINARY, () => {
      calls.cloudinary += 1;
      return HttpResponse.json({
        secure_url:
          "https://res.cloudinary.com/demo-cloud/image/upload/v1/consumers/7/products/a.webp",
        url: "http://res.cloudinary.com/demo-cloud/image/upload/v1/consumers/7/products/a.webp",
        public_id: "consumers/7/products/a",
      });
    }),
  );
  return calls;
}

const picker = (container: HTMLElement) =>
  container.querySelector('input[type="file"]') as HTMLInputElement;

describe("ImageInput uploads", () => {
  it("[CO-UPL-008] a WEBP picture is signed for the component's purpose, uploaded, and its Cloudinary URL is reported", async () => {
    const calls = track();
    const onChange = vi.fn();
    const { user, container } = renderWithProviders(
      <ImageInput
        name="image"
        purpose="product_image"
        useForm={false}
        onChange={onChange}
      />,
    );
    await user.upload(picker(container), file("a.webp", "image/webp"));
    await waitFor(() => expect(onChange).toHaveBeenCalled());
    expect(calls.signature).toEqual([{ purpose: "product_image" }]);
    expect(calls.cloudinary).toBe(1);
    expect(onChange).toHaveBeenLastCalledWith([
      "https://res.cloudinary.com/demo-cloud/image/upload/v1/consumers/7/products/a.webp",
    ]);
  });

  it("[CO-UPL-009] a picture over 30 MB is refused with a message and never signed or uploaded", async () => {
    const calls = track();
    const { user, container } = renderWithProviders(
      <ImageInput name="image" purpose="shop_logo" useForm={false} />,
    );
    await user.upload(
      picker(container),
      file("big.png", "image/png", 30 * 1024 * 1024 + 1),
    );
    expect(
      await screen.findByText("Image must be smaller than 30MB."),
    ).toBeTruthy();
    expect(calls.signature).toEqual([]);
    expect(calls.cloudinary).toBe(0);
  });

  it("[CO-UPL-012] a phone photo over 3 MB is accepted: it is made smaller in the browser and the small file is what is uploaded", async () => {
    const calls = track();
    const sent: number[] = [];
    server.use(
      http.post(CLOUDINARY, async ({ request }) => {
        const form = await request.formData();
        sent.push((form.get("file") as File).size);
        return HttpResponse.json({
          secure_url:
            "https://res.cloudinary.com/demo-cloud/image/upload/v1/consumers/7/products/a.jpg",
          url: "http://res.cloudinary.com/demo-cloud/image/upload/v1/consumers/7/products/a.jpg",
          public_id: "consumers/7/products/a",
        });
      }),
    );
    vi.mocked(shrinkImage).mockResolvedValueOnce(
      file("photo.jpg", "image/jpeg", 900_000),
    );
    const onChange = vi.fn();
    const { user, container } = renderWithProviders(
      <ImageInput
        name="image"
        purpose="product_image"
        useForm={false}
        onChange={onChange}
      />,
    );
    await user.upload(
      picker(container),
      file("photo.jpg", "image/jpeg", 9 * 1024 * 1024),
    );
    await waitFor(() => expect(onChange).toHaveBeenCalled());
    expect(sent).toEqual([900_000]);
    expect(calls.signature).toEqual([{ purpose: "product_image" }]);
    // asked to fit the server's limit
    expect(shrinkImage).toHaveBeenCalledWith(expect.any(File), {
      maxBytes: 3 * 1024 * 1024,
    });
  });

  it("[CO-UPL-010] a PDF or GIF is refused; only JPG, PNG and WEBP pictures are accepted", async () => {
    const calls = track();
    const { container } = renderWithProviders(
      <ImageInput name="image" purpose="brand_logo" useForm={false} />,
    );
    expect(picker(container).accept).toBe(".jpg, .jpeg, .png, .webp");
    // fireEvent bypasses the accept filter, as a drag-and-drop would
    fireEvent.change(picker(container), {
      target: { files: [file("doc.pdf", "application/pdf")] },
    });
    expect(
      await screen.findByText("You can only upload JPG, PNG or WEBP images."),
    ).toBeTruthy();
    expect(calls.signature).toEqual([]);
  });

  it("[CO-UPL-011] when the server refuses to sign, the toast carries the server's sentence", async () => {
    server.use(
      http.post(`${API}${endpoints.uploadSignature}`, () =>
        fail(403, "You do not have permission to upload this kind of image."),
      ),
    );
    const { user, container } = renderWithProviders(
      <ImageInput name="image" purpose="brand_logo" useForm={false} />,
    );
    await user.upload(picker(container), file("a.png", "image/png"));
    expect(
      await screen.findByText(
        "You do not have permission to upload this kind of image.",
      ),
    ).toBeTruthy();
  });
});
