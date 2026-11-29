import {
  ForbiddenException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '../../config/config.service';
import { signCloudinaryParams } from './cloudinary-signature.util';
import {
  UPLOAD_ALLOWED_FORMATS,
  UPLOAD_MAX_BYTES,
  UPLOAD_PURPOSES,
  UPLOAD_SIGNATURE_VALIDITY_SECONDS,
  UploadPurpose,
} from './upload-purposes';

export interface UploadSignature {
  /** Where to POST: https://api.cloudinary.com/v1_1/<cloud_name>/image/upload */
  upload_url: string;
  cloud_name: string;
  api_key: string;
  /** Unix seconds; the browser must send exactly this value */
  timestamp: number;
  signature: string;
  /** `consumers/<consumer_id>/<purpose folder>`: signed, so the browser cannot move the upload elsewhere */
  folder: string;
  /** Signed as well: Cloudinary refuses other formats */
  allowed_formats: string;
  /** The app refuses larger files before uploading (Cloudinary has no per-request size field) */
  max_bytes: number;
  /** Unix seconds after which Cloudinary rejects the signature */
  expires_at: number;
}

@Injectable()
export class UploadsService {
  constructor(private readonly config: ConfigService) {}

  /**
   * Signs one image upload for the signed-in shop. The shop id and the folder come from the login, the purpose
   * decides the permissions, formats and folder segment; nothing the browser sends can widen them.
   */
  signUpload(
    user: { consumer_id?: number | string; permissions?: string[] },
    purpose: UploadPurpose,
    now: Date = new Date(),
  ): UploadSignature {
    const rules = UPLOAD_PURPOSES[purpose];
    const held = user.permissions ?? [];
    if (!rules.permissions.some((permission) => held.includes(permission))) {
      throw new ForbiddenException(
        'You do not have permission to upload this kind of image.',
      );
    }

    const consumerId = Number(user.consumer_id);
    if (!Number.isInteger(consumerId) || consumerId <= 0) {
      throw new ForbiddenException('Please sign in again.');
    }

    const cloudName = this.config.cloudinaryCloudName;
    const apiKey = this.config.cloudinaryApiKey;
    const apiSecret = this.config.cloudinaryApiSecret;
    if (!cloudName || !apiKey || !apiSecret) {
      throw new ServiceUnavailableException(
        'Image uploads are not set up yet. Please contact PosBuzz support.',
      );
    }

    const timestamp = Math.floor(now.getTime() / 1000);
    const folder = `consumers/${consumerId}/${rules.folder}`;
    const signature = signCloudinaryParams(
      { allowed_formats: UPLOAD_ALLOWED_FORMATS, folder, timestamp },
      apiSecret,
    );
    return {
      upload_url: `https://api.cloudinary.com/v1_1/${cloudName}/image/upload`,
      cloud_name: cloudName,
      api_key: apiKey,
      timestamp,
      signature,
      folder,
      allowed_formats: UPLOAD_ALLOWED_FORMATS,
      max_bytes: UPLOAD_MAX_BYTES,
      expires_at: timestamp + UPLOAD_SIGNATURE_VALIDITY_SECONDS,
    };
  }
}
