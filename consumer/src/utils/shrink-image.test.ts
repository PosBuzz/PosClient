import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  RECOMMENDED_PRODUCT_PICTURE,
  SHRINK_MAX_SIDE,
  SHRINK_MIN_BYTES,
  shrinkImage,
} from "./shrink-image";

const LIMIT = 3 * 1024 * 1024;
const MB = 1024 * 1024;

/** A picture of `bytes` bytes that the fake browser reads as `width` x `height` */
const picture = (name: string, type: string, bytes: number) =>
  new File([new Uint8Array(bytes)], name, { type });

interface Fake {
  /** what the canvas was drawn at, in order */
  sizes: Array<{ width: number; height: number }>;
  /** types asked of toBlob, in order */
  types: string[];
  bitmapOptions: unknown[];
}

/**
 * jsdom decodes and draws nothing, so the browser is faked: `createImageBitmap` answers `width` x `height`, the canvas
 * remembers its size, and `toBlob` returns a file whose size is `bytesFor(width, height, type)`.
 */
function fakeBrowser(
  width: number,
  height: number,
  bytesFor: (w: number, h: number, type: string) => number,
  options: { transparent?: boolean } = {},
): Fake {
  const fake: Fake = { sizes: [], types: [], bitmapOptions: [] };
  vi.stubGlobal(
    "createImageBitmap",
    vi.fn(async (_file: Blob, bitmapOptions: unknown) => {
      fake.bitmapOptions.push(bitmapOptions);
      return { width, height, close: () => undefined };
    }),
  );
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
    function (this: HTMLCanvasElement) {
      return {
        clearRect: () => undefined,
        drawImage: (
          _i: unknown,
          _x: number,
          _y: number,
          w: number,
          h: number,
        ) => fake.sizes.push({ width: w, height: h }),
        getImageData: (_x: number, _y: number, w: number, h: number) => ({
          data: new Uint8ClampedArray(w * h * 4).fill(
            options.transparent ? 0 : 255,
          ),
        }),
      } as unknown as CanvasRenderingContext2D;
    } as never,
  );
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(function (
    this: HTMLCanvasElement,
    callback: BlobCallback,
    type?: string,
  ) {
    fake.types.push(type ?? "");
    callback(
      new Blob(
        [new Uint8Array(bytesFor(this.width, this.height, type ?? ""))],
        {
          type,
        },
      ),
    );
  });
  return fake;
}

describe("shrinking a picture in the browser", () => {
  beforeEach(() => vi.restoreAllMocks());
  afterEach(() => vi.unstubAllGlobals());

  it("[CO-SHRINK-001] a small picture is sent as it is: it is not even read", async () => {
    const fake = fakeBrowser(800, 600, () => 1);
    const small = picture("logo.png", "image/png", SHRINK_MIN_BYTES - 1);
    expect(await shrinkImage(small, { maxBytes: LIMIT })).toBe(small);
    expect(fake.sizes).toEqual([]);
    expect(createImageBitmap).not.toHaveBeenCalled();
  });

  it("[CO-SHRINK-002] a phone photo has its long side cut to 2000 px, keeps its orientation and shape, becomes a JPEG under the limit, and keeps its name", async () => {
    // 4000 x 3000 at 9 MB; one byte per 4 pixels of output
    const fake = fakeBrowser(4000, 3000, (w, h) => (w * h) / 4);
    const photo = picture("IMG_0042.JPG", "image/jpeg", 9 * MB);
    const result = await shrinkImage(photo, { maxBytes: LIMIT });
    expect(fake.sizes).toEqual([{ width: SHRINK_MAX_SIDE, height: 1500 }]);
    expect(result).not.toBe(photo);
    expect(result.type).toBe("image/jpeg");
    expect(result.name).toBe("IMG_0042.jpg");
    expect(result.size).toBeLessThanOrEqual(LIMIT);
    // the way the phone held the camera is applied to the pixels
    expect(fake.bitmapOptions[0]).toEqual({ imageOrientation: "from-image" });
    // a portrait photo keeps its ratio, long side 2000
    const portrait = fakeBrowser(3000, 4000, (w, h) => (w * h) / 4);
    await shrinkImage(picture("p.jpg", "image/jpeg", 9 * MB), {
      maxBytes: LIMIT,
    });
    expect(portrait.sizes).toEqual([{ width: 1500, height: SHRINK_MAX_SIDE }]);
  });

  it("[CO-SHRINK-003] a picture is never made bigger: one already under 2000 px but over the limit keeps its size in pixels", async () => {
    const fake = fakeBrowser(1600, 2000, (w, h) => (w * h) / 2);
    const result = await shrinkImage(picture("a.jpg", "image/jpeg", 4 * MB), {
      maxBytes: LIMIT,
    });
    expect(fake.sizes).toEqual([{ width: 1600, height: 2000 }]);
    expect(result.size).toBeLessThanOrEqual(LIMIT);
  });

  it("[CO-SHRINK-004] a PNG with see-through parts stays a PNG; a flat PNG that is still too big becomes a JPEG", async () => {
    const png = (w: number, h: number, type: string) =>
      type === "image/png" ? w * h * 1.2 : (w * h) / 8;
    const see = fakeBrowser(4000, 3000, png, { transparent: true });
    const logo = await shrinkImage(picture("logo.png", "image/png", 9 * MB), {
      maxBytes: LIMIT,
    });
    expect(logo.type).toBe("image/png");
    expect(logo.name).toBe("logo.png");
    expect(see.types[0]).toBe("image/png");
    // see-through parts are never flattened into a JPEG, even when a smaller side is needed to fit
    expect(see.types).toEqual(["image/png", "image/png"]);

    const flat = fakeBrowser(4000, 3000, png);
    const photo = await shrinkImage(picture("shot.png", "image/png", 9 * MB), {
      maxBytes: LIMIT,
    });
    expect(flat.types.slice(0, 2)).toEqual(["image/png", "image/jpeg"]);
    expect(photo.type).toBe("image/jpeg");
    expect(photo.name).toBe("shot.jpg");
    expect(photo.size).toBeLessThanOrEqual(LIMIT);
  });

  it("[CO-SHRINK-005] a WEBP stays a WEBP", async () => {
    const fake = fakeBrowser(4000, 3000, (w, h) => (w * h) / 8);
    const result = await shrinkImage(picture("a.webp", "image/webp", 6 * MB), {
      maxBytes: LIMIT,
    });
    expect(fake.types).toEqual(["image/webp"]);
    expect(result.type).toBe("image/webp");
    expect(result.name).toBe("a.webp");
  });

  it("[CO-SHRINK-006] when the first try is still over the limit it tries a smaller side, step by step, and stops at the first that fits", async () => {
    // a big output: only the 80 % try fits
    const fake = fakeBrowser(4000, 3000, (w, h) => (w * h) / 0.9);
    const result = await shrinkImage(picture("a.jpg", "image/jpeg", 9 * MB), {
      maxBytes: LIMIT,
    });
    expect(fake.sizes.map((s) => s.width)).toEqual([2000, 1600]);
    expect(result.size).toBeLessThanOrEqual(LIMIT);
  });

  it("[CO-SHRINK-007] when nothing makes it small enough the smallest try is returned and the caller's size check refuses it", async () => {
    fakeBrowser(4000, 3000, (w, h) => w * h * 10);
    const result = await shrinkImage(picture("a.jpg", "image/jpeg", 20 * MB), {
      maxBytes: LIMIT,
    });
    expect(result.size).toBeGreaterThan(LIMIT);
    expect(result.type).toBe("image/jpeg");
  });

  it("[CO-SHRINK-008] a picture the browser cannot read, a file that is not a JPG, PNG or WEBP, and a canvas that cannot be had all come back untouched", async () => {
    vi.stubGlobal(
      "createImageBitmap",
      vi.fn(async () => {
        throw new Error("cannot decode");
      }),
    );
    vi.stubGlobal("Image", undefined);
    const broken = picture("a.jpg", "image/jpeg", 9 * MB);
    expect(await shrinkImage(broken, { maxBytes: LIMIT })).toBe(broken);
    const gif = picture("a.gif", "image/gif", 9 * MB);
    expect(await shrinkImage(gif, { maxBytes: LIMIT })).toBe(gif);
    fakeBrowser(4000, 3000, () => 1);
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    const photo = picture("b.jpg", "image/jpeg", 9 * MB);
    expect(await shrinkImage(photo, { maxBytes: LIMIT })).toBe(photo);
  });

  it("[CO-SHRINK-009] the recommendation shown beside the picture upload is 1600 x 2000 px, 4:5", () => {
    expect(RECOMMENDED_PRODUCT_PICTURE).toBe("1600 × 2000 px (4:5)");
  });
});
