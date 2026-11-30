/** A picture as the storefront receives it (docs/online-store/storefront-api.md section 2). The Cloudinary id never leaves the server. */
export interface StoreImage {
  id: number;
  alt: string | null;
  width: number | null;
  height: number | null;
  url: string;
  url_template: string;
}

export const DEFAULT_IMAGE_WIDTH = 1200;

export interface MediaRow {
  id: number;
  cloudinary_public_id: string;
  alt: string | null;
  width: number | null;
  height: number | null;
}

/** `https://res.cloudinary.com/<cloud>/image/upload/f_auto,q_auto,c_limit,w_{w}/<public id>` with the width left to the caller */
export function imageUrlTemplate(cloudName: string, publicId: string): string {
  const id = publicId.split('/').map(encodeURIComponent).join('/');
  return `https://res.cloudinary.com/${cloudName}/image/upload/f_auto,q_auto,c_limit,w_{w}/${id}`;
}

export function toStoreImage(
  media: MediaRow,
  cloudName: string | undefined,
): StoreImage {
  const template = imageUrlTemplate(
    cloudName ?? 'demo',
    media.cloudinary_public_id,
  );
  return {
    id: media.id,
    alt: media.alt,
    width: media.width,
    height: media.height,
    url: template.replace('{w}', String(DEFAULT_IMAGE_WIDTH)),
    url_template: template,
  };
}
