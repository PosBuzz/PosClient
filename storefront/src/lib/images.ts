import type { Image } from './contract';

/** A picture at a width (Cloudinary does the resizing) */
export const imageAt = (image: Image, width: number) => image.url_template.replace('{w}', String(width));

export const srcSet = (image: Image, widths: number[]) => widths.map((width) => `${imageAt(image, width)} ${width}w`).join(', ');
