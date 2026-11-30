import {
  ForbiddenException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '../../config/config.service';
import { ConsumerPermission } from '../../auth/enums/consumerPermissions.enum';
import { GroupPermission } from '../../common/features/permission-catalog';
import { signCloudinaryParams } from './cloudinary-signature.util';
import { UploadsService } from './uploads.service';
import {
  UPLOAD_ALLOWED_FORMATS,
  UPLOAD_MAX_BYTES,
  UPLOAD_PURPOSES,
  UploadPurpose,
} from './upload-purposes';

const SECRET = 'test-secret-not-real';
const NOW = new Date('2026-11-29T10:00:00.000Z');
const TS = Math.floor(NOW.getTime() / 1000);

const configured = {
  cloudinaryCloudName: 'demo-cloud',
  cloudinaryApiKey: '123456',
  cloudinaryApiSecret: SECRET,
} as unknown as ConfigService;
const unconfigured = {} as unknown as ConfigService;

const user = (consumer_id: number, permissions: string[]) => ({
  consumer_id,
  permissions,
});

describe('UploadsService', () => {
  const service = new UploadsService(configured);

  it('[BE-UPL-010] {UploadsService.signUpload} signs the folder of the signed-in shop, the allowed formats and the timestamp, and returns what the browser must send', () => {
    const result = service.signUpload(
      user(7, [ConsumerPermission.companyProfile]),
      'shop_logo',
      NOW,
    );
    expect(result).toEqual({
      upload_url: 'https://api.cloudinary.com/v1_1/demo-cloud/image/upload',
      cloud_name: 'demo-cloud',
      api_key: '123456',
      timestamp: TS,
      folder: 'consumers/7/brand',
      allowed_formats: 'jpg,jpeg,png,webp',
      max_bytes: 3 * 1024 * 1024,
      expires_at: TS + 3600,
      signature: signCloudinaryParams(
        {
          allowed_formats: 'jpg,jpeg,png,webp',
          folder: 'consumers/7/brand',
          timestamp: TS,
        },
        SECRET,
      ),
    });
    // deterministic: the same inputs give the same signature
    expect(
      service.signUpload(
        user(7, [ConsumerPermission.companyProfile]),
        'shop_logo',
        NOW,
      ).signature,
    ).toBe(result.signature);
    // the API secret is never part of the response
    expect(JSON.stringify(result)).not.toContain(SECRET);
  });

  it('[BE-UPL-011] {UploadsService.signUpload} one shop never gets a signature for another shop’s folder: the folder follows the login, and each purpose has its own segment', () => {
    const permissions = [ConsumerPermission.add_product];
    const a = service.signUpload(user(1, permissions), 'product_image', NOW);
    const b = service.signUpload(user(2, permissions), 'product_image', NOW);
    expect(a.folder).toBe('consumers/1/products');
    expect(b.folder).toBe('consumers/2/products');
    expect(a.signature).not.toBe(b.signature);
    // a signature for shop 1 does not verify for shop 2's folder
    expect(a.signature).not.toBe(
      signCloudinaryParams(
        { allowed_formats: a.allowed_formats, folder: b.folder, timestamp: TS },
        SECRET,
      ),
    );
    const folders = (Object.keys(UPLOAD_PURPOSES) as UploadPurpose[]).map(
      (purpose) =>
        service.signUpload(
          user(9, [
            ConsumerPermission.companyProfile,
            ConsumerPermission.add_product,
            GroupPermission.messagingSettings,
            GroupPermission.onlineStoreProductsEdit,
          ]),
          purpose,
          NOW,
        ).folder,
    );
    expect(new Set(folders).size).toBe(folders.length);
    for (const folder of folders) {
      expect(folder).toMatch(/^consumers\/9\/[a-z-]+$/);
    }
  });

  it('[BE-UPL-012] {UploadsService.signUpload} only pictures are signed (jpg, jpeg, png, webp; no pdf) with a 3 MB limit', () => {
    expect(UPLOAD_ALLOWED_FORMATS).toBe('jpg,jpeg,png,webp');
    expect(UPLOAD_MAX_BYTES).toBe(3145728);
    const result = service.signUpload(
      user(1, [ConsumerPermission.edit_product]),
      'brand_logo',
      NOW,
    );
    expect(result.allowed_formats.split(',')).not.toContain('pdf');
    expect(result.max_bytes).toBe(3145728);
  });

  it('[BE-UPL-013] {UploadsService.signUpload} the permission depends on the purpose: the shop profile for logos, adding or editing products for brand and product pictures', () => {
    const forbid = (permissions: string[], purpose: UploadPurpose) => {
      try {
        service.signUpload(user(1, permissions), purpose, NOW);
      } catch (error) {
        return error;
      }
      return null;
    };
    const denied = forbid([ConsumerPermission.sales], 'shop_logo');
    expect(denied).toBeInstanceOf(ForbiddenException);
    expect((denied as ForbiddenException).message).toBe(
      'You do not have permission to upload this kind of image.',
    );
    expect(
      forbid([ConsumerPermission.add_product], 'shop_logo'),
    ).toBeInstanceOf(ForbiddenException);
    expect(
      forbid([ConsumerPermission.companyProfile], 'product_image'),
    ).toBeInstanceOf(ForbiddenException);
    expect(forbid([], 'brand_logo')).toBeInstanceOf(ForbiddenException);
    expect(
      forbid([ConsumerPermission.add_product], 'product_image'),
    ).toBeNull();
    expect(
      forbid([ConsumerPermission.edit_product], 'product_image'),
    ).toBeNull();
    expect(forbid([ConsumerPermission.add_product], 'brand_logo')).toBeNull();
    expect(forbid([ConsumerPermission.companyProfile], 'shop_logo')).toBeNull();
  });

  it('[BE-SMS-200] {UploadsService.signUpload} masking documents are signed into the shop’s own masking-documents folder, for messaging settings only', () => {
    const signed = service.signUpload(
      user(4, [GroupPermission.messagingSettings]),
      'masking_document',
      NOW,
    );
    expect(signed.folder).toBe('consumers/4/masking-documents');
    expect(() =>
      service.signUpload(
        user(4, [ConsumerPermission.add_product]),
        'masking_document',
        NOW,
      ),
    ).toThrow(ForbiddenException);
  });

  it('[BE-SPUB-001] {UploadsService.signUpload} website pictures are signed into the shop’s own store folder, for anyone who may edit the storefront, products or SEO and nobody else', () => {
    for (const permission of [
      GroupPermission.onlineStoreProductsEdit,
      GroupPermission.onlineStoreStorefrontEdit,
      GroupPermission.onlineStoreSeo,
    ]) {
      expect(
        service.signUpload(user(4, [permission]), 'store_media', NOW).folder,
      ).toBe('consumers/4/store');
    }
    expect(() =>
      service.signUpload(
        user(4, [
          ConsumerPermission.add_product,
          GroupPermission.onlineStoreView,
        ]),
        'store_media',
        NOW,
      ),
    ).toThrow(ForbiddenException);
  });

  it('[BE-UPL-014] {UploadsService.signUpload} a login without a usable shop id is refused', () => {
    for (const id of [undefined, 0, -1, 'abc', 1.5]) {
      expect(() =>
        service.signUpload(
          {
            consumer_id: id as any,
            permissions: [ConsumerPermission.companyProfile],
          },
          'shop_logo',
          NOW,
        ),
      ).toThrow(ForbiddenException);
    }
  });

  it('[BE-UPL-015] {UploadsService.signUpload} without all three Cloudinary settings the answer is a readable 503, never an unsigned or partial signature', () => {
    for (const missing of [
      'cloudinaryCloudName',
      'cloudinaryApiKey',
      'cloudinaryApiSecret',
    ]) {
      const partial = {
        ...(configured as any),
        [missing]: undefined,
      } as ConfigService;
      expect(() =>
        new UploadsService(partial).signUpload(
          user(1, [ConsumerPermission.companyProfile]),
          'shop_logo',
          NOW,
        ),
      ).toThrow(ServiceUnavailableException);
    }
    expect(() =>
      new UploadsService(unconfigured).signUpload(
        user(1, [ConsumerPermission.companyProfile]),
        'shop_logo',
        NOW,
      ),
    ).toThrow(
      'Image uploads are not set up yet. Please contact PosBuzz support.',
    );
  });
});
