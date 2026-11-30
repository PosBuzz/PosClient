import {
  BadRequestException,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { GroupPermission } from '../common/features/permission-catalog';
import { ConfigService } from '../config/config.service';
import { PrismaService } from '../prisma/prisma.service';
import { toStoreImage } from './store-image';
import { RegisterStoreMediaDto } from './store-media.dto';
import { StoreActor, StoreService } from './store.service';

/** Any one of these lets a user add website pictures (the same list the upload signature asks for) */
export const STORE_MEDIA_PERMISSIONS: readonly string[] = [
  GroupPermission.onlineStoreProductsEdit,
  GroupPermission.onlineStoreStorefrontEdit,
  GroupPermission.onlineStoreSeo,
];

@Injectable()
export class StoreMediaService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly store: StoreService,
    private readonly config: ConfigService,
  ) {}

  /**
   * Records a picture the browser uploaded with a signature from `/consumer/uploads/signature` (purpose `store_media`).
   * Only an id inside this shop's own folder is accepted, so one shop can never name another's picture.
   */
  async register(
    consumerId: number,
    dto: RegisterStoreMediaDto,
    actor: StoreActor & { permissions?: string[] } = {},
  ) {
    if (!STORE_MEDIA_PERMISSIONS.some((p) => actor.permissions?.includes(p))) {
      throw new ForbiddenException(
        'You do not have permission to add website pictures.',
      );
    }
    const folder = `consumers/${consumerId}/store/`;
    if (
      !dto.public_id.startsWith(folder) ||
      !/^[A-Za-z0-9_-]+$/.test(dto.public_id.slice(folder.length))
    ) {
      throw new BadRequestException(
        'That picture was not uploaded for your shop.',
      );
    }
    await this.store.ensureStore(consumerId);
    const data = {
      width: dto.width,
      height: dto.height,
      bytes: dto.bytes,
      mime: `image/${dto.format === 'jpg' ? 'jpeg' : dto.format}`,
      alt: dto.alt?.trim() || null,
    };
    const media = await this.prisma.storeMedia.upsert({
      where: {
        consumer_id_cloudinary_public_id: {
          consumer_id: consumerId,
          cloudinary_public_id: dto.public_id,
        },
      },
      create: {
        ...data,
        consumer_id: consumerId,
        cloudinary_public_id: dto.public_id,
        kind: dto.kind ?? 'SITE',
        created_by: actor.userId ?? null,
      },
      update: data,
    });
    const image = toStoreImage(media, this.config.cloudinaryCloudName);
    return {
      media_id: media.id,
      url: image.url,
      url_template: image.url_template,
      alt: media.alt,
    };
  }
}
