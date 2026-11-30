import type { Image } from '@/lib/contract';
import { imageAt, srcSet } from '@/lib/images';

const WIDTHS = [320, 480, 640, 960, 1280];

/** A Cloudinary picture with sizes; the placeholder keeps the layout when a product has none */
export function ShopImage({
  image,
  alt,
  sizes,
  eager,
  className,
}: {
  image: Image | null;
  alt: string;
  sizes: string;
  eager?: boolean;
  className?: string;
}) {
  if (!image) {
    return (
      <div className={`flex items-center justify-center bg-neutral-100 text-xs text-neutral-500 ${className ?? ''}`} role="img" aria-label={alt}>
        No picture
      </div>
    );
  }
  return (
    <img
      src={imageAt(image, 640)}
      srcSet={srcSet(image, WIDTHS)}
      sizes={sizes}
      alt={image.alt || alt}
      width={image.width ?? undefined}
      height={image.height ?? undefined}
      loading={eager ? 'eager' : 'lazy'}
      fetchPriority={eager ? 'high' : undefined}
      decoding="async"
      className={`bg-neutral-100 object-cover ${className ?? ''}`}
    />
  );
}
