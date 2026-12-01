/**
 * Phone cameras make pictures of 8 to 15 MB, far over the 3 MB the server takes. Before a picture is sent, a big one is
 * made smaller in the browser (D-113): the longest side becomes at most 2000 px, the way the phone held it stays (the EXIF
 * turn is applied to the pixels), and a picture with see-through parts stays see-through. A picture that is already small
 * enough is sent untouched, so nothing is re-compressed for no reason. A picture is never made bigger.
 */
export const SHRINK_MAX_SIDE = 2000;
/** Longest side tried again, in steps, when the first result is still over the size limit */
const STEPS = [1, 0.8, 0.64, 0.5];
const JPEG_QUALITY = 0.86;
const WEBP_QUALITY = 0.84;

export const RECOMMENDED_PRODUCT_PICTURE = "1600 × 2000 px (4:5)";

/** A picture under this size is sent as it is: nothing is decoded, nothing re-compressed (a phone photo is several MB) */
export const SHRINK_MIN_BYTES = 800 * 1024;
/** How long the browser gets to read a picture before the original is sent instead */
const DECODE_TIMEOUT_MS = 20_000;

export interface ShrinkOptions {
  maxSide?: number;
  /** The server's limit: a result under it is what we are after */
  maxBytes: number;
}

type Source = {
  width: number;
  height: number;
  draw: (context: CanvasRenderingContext2D, w: number, h: number) => void;
  close: () => void;
};

/** Reads the picture with its orientation applied; null when the browser cannot decode it */
async function open(file: File): Promise<Source | null> {
  if (typeof createImageBitmap === "function") {
    try {
      const bitmap = await createImageBitmap(file, {
        imageOrientation: "from-image",
      });
      return {
        width: bitmap.width,
        height: bitmap.height,
        draw: (context, w, h) => context.drawImage(bitmap, 0, 0, w, h),
        close: () => bitmap.close?.(),
      };
    } catch {
      // fall through to the <img> route
    }
  }
  if (
    typeof Image === "undefined" ||
    typeof URL?.createObjectURL !== "function"
  ) {
    return null;
  }
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const element = new Image();
      const timer = setTimeout(
        () => reject(new Error("the picture took too long to read")),
        DECODE_TIMEOUT_MS,
      );
      element.onload = () => {
        clearTimeout(timer);
        resolve(element);
      };
      element.onerror = () => {
        clearTimeout(timer);
        reject(new Error("unreadable image"));
      };
      element.src = url;
    });
    // <img> already shows the picture turned the right way up in current browsers
    return {
      width: img.naturalWidth,
      height: img.naturalHeight,
      draw: (context, w, h) => context.drawImage(img, 0, 0, w, h),
      close: () => undefined,
    };
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(url);
  }
}

const toBlob = (canvas: HTMLCanvasElement, type: string, quality?: number) =>
  new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, quality));

/** Whether any pixel is not fully opaque */
function hasTransparency(
  context: CanvasRenderingContext2D,
  w: number,
  h: number,
) {
  const { data } = context.getImageData(0, 0, w, h);
  for (let i = 3; i < data.length; i += 4) if (data[i] < 255) return true;
  return false;
}

const extensionOf = (type: string) =>
  type === "image/png" ? "png" : type === "image/webp" ? "webp" : "jpg";

/**
 * Returns a file to upload: the same file when it is small enough already, otherwise a smaller one of the same kind (PNG stays
 * PNG so it keeps its see-through parts; a PNG without any may become a JPEG when it is still too big). When the picture cannot
 * be read or made small enough, the original comes back and the caller's size check says so.
 */
export async function shrinkImage(
  file: File,
  { maxSide = SHRINK_MAX_SIDE, maxBytes }: ShrinkOptions,
): Promise<File> {
  if (!/^image\/(jpeg|png|webp)$/.test(file.type)) return file;
  if (file.size < SHRINK_MIN_BYTES) return file;
  const source = await open(file);
  if (!source) return file;
  try {
    const longest = Math.max(source.width, source.height);
    // Small in both ways: leave it alone
    if (longest <= maxSide && file.size <= maxBytes) return file;

    const canvas = document.createElement("canvas");
    let best: Blob | null = null;
    for (const step of STEPS) {
      const side = Math.min(longest, Math.round(maxSide * step));
      const ratio = side / longest;
      const w = Math.max(1, Math.round(source.width * ratio));
      const h = Math.max(1, Math.round(source.height * ratio));
      canvas.width = w;
      canvas.height = h;
      const context = canvas.getContext("2d", { willReadFrequently: true });
      if (!context) return file;
      context.clearRect(0, 0, w, h);
      source.draw(context, w, h);

      let type = file.type;
      let blob: Blob | null;
      if (type === "image/png") {
        blob = await toBlob(canvas, "image/png");
        if (blob && blob.size > maxBytes && !hasTransparency(context, w, h)) {
          // A flat PNG photo is far smaller as a JPEG
          const flat = await toBlob(canvas, "image/jpeg", JPEG_QUALITY);
          if (flat) {
            blob = flat;
            type = "image/jpeg";
          }
        }
      } else if (type === "image/webp") {
        blob = await toBlob(canvas, "image/webp", WEBP_QUALITY);
      } else {
        blob = await toBlob(canvas, "image/jpeg", JPEG_QUALITY);
      }
      if (!blob) return file;
      if (!best || blob.size < best.size) best = blob;
      if (blob.size <= maxBytes) {
        best = blob;
        break;
      }
    }
    if (!best || best.size >= file.size) {
      // Nothing smaller came out: when the side was already small the original is the better file
      return longest <= maxSide ? file : wrap(file, best);
    }
    return wrap(file, best);
  } finally {
    source.close();
  }
}

function wrap(original: File, blob: Blob | null): File {
  if (!blob) return original;
  const base = original.name.replace(/\.[^.]+$/, "") || "picture";
  return new File([blob], `${base}.${extensionOf(blob.type)}`, {
    type: blob.type,
    lastModified: Date.now(),
  });
}
