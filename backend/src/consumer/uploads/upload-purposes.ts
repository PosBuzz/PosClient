import { ConsumerPermission } from '../../auth/enums/consumerPermissions.enum';
import { GroupPermission } from '../../common/features/permission-catalog';

/**
 * What a shop may upload to Cloudinary. A purpose fixes the folder segment, the formats, the size limit and the
 * permissions (any one is enough) a user needs, so the browser cannot choose any of them.
 *
 * Folder: `consumers/<consumer_id>/<folder>`; the consumer id always comes from the signed-in user, never from the
 * request. Pictures that were uploaded before signing (folder `posbuzz`) keep working: only their URLs are stored.
 */
export const UPLOAD_PURPOSES = {
  /** The shop's full logo and square app icon (Profile) */
  shop_logo: {
    folder: 'brand',
    permissions: [ConsumerPermission.companyProfile],
  },
  /** A product brand's logo */
  brand_logo: {
    folder: 'brands',
    permissions: [
      ConsumerPermission.add_product,
      ConsumerPermission.edit_product,
    ],
  },
  /** A product variant's picture */
  product_image: {
    folder: 'products',
    permissions: [
      ConsumerPermission.add_product,
      ConsumerPermission.edit_product,
    ],
  },
  /** A picture of the website: product gallery, collection cover, logo or page section (Online Store) */
  store_media: {
    folder: 'store',
    permissions: [
      GroupPermission.onlineStoreProductsEdit,
      GroupPermission.onlineStoreStorefrontEdit,
      GroupPermission.onlineStoreSeo,
    ],
  },
  /** Scans or photos of the documents MiMSMS needs for a masked sender ID (PLAN 22.3): trade licence, NID or passport, BIN/TIN, signed form */
  masking_document: {
    folder: 'masking-documents',
    permissions: [GroupPermission.messagingSettings],
  },
} as const;

export type UploadPurpose = keyof typeof UPLOAD_PURPOSES;
export const UPLOAD_PURPOSE_KEYS = Object.keys(UPLOAD_PURPOSES) as [
  UploadPurpose,
  ...UploadPurpose[],
];

/** Pictures only (no purpose accepts PDFs or other documents today). Cloudinary refuses anything else. */
export const UPLOAD_ALLOWED_FORMATS = 'jpg,jpeg,png,webp';

/** 3 MB per picture (docs/online-store/PLAN.md section 9, item 4). Enforced by the app; Cloudinary has no per-request size field. */
export const UPLOAD_MAX_BYTES = 3 * 1024 * 1024;

/** Cloudinary accepts a signed request whose timestamp is at most one hour old; the signature carries no longer life than that. */
export const UPLOAD_SIGNATURE_VALIDITY_SECONDS = 3600;
