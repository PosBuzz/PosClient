import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { StoreActor, StoreService } from './store.service';
import { writeStoreAudit } from './store-provisioning';
import { UpdateStoreSeoDto } from './store-seo.dto';
import { hashPreviewToken, newPreviewToken } from './store-preview';

/** The SEO & Google tab and the preview link (docs/online-store/PLAN.md 7 and 11) */
@Injectable()
export class StoreSeoService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly store: StoreService,
  ) {}

  async get(consumerId: number) {
    const store = await this.store.ensureStore(consumerId);
    const primary = await this.prisma.storeDomain.findFirst({
      where: { consumer_id: consumerId, is_primary: true },
      select: { hostname: true },
    });
    return {
      allow_search_engines: store.allow_search_engines,
      search_console_token: store.search_console_token,
      local_business_markup: store.local_business_markup,
      store_status: store.status,
      site_host: primary?.hostname ?? null,
      has_preview_link: store.preview_token_hash !== null,
      preview_link_created_at: store.preview_token_created_at,
    };
  }

  async update(consumerId: number, dto: UpdateStoreSeoDto, actor: StoreActor) {
    await this.store.ensureStore(consumerId);
    await this.prisma.$transaction(async (tx) => {
      await tx.store.update({
        where: { consumer_id: consumerId },
        data: {
          allow_search_engines: dto.allow_search_engines,
          search_console_token: dto.search_console_token,
          local_business_markup: dto.local_business_markup,
        },
      });
      await writeStoreAudit(tx, {
        consumerId,
        userId: actor.userId,
        ip: actor.ip,
        action: 'seo.updated',
        entity: 'store',
        diff: { ...dto },
      });
    });
    return this.get(consumerId);
  }

  /** Makes a new preview link, which replaces the old one. The token is returned this once and never again. */
  async createPreview(consumerId: number, actor: StoreActor) {
    await this.store.ensureStore(consumerId);
    const token = newPreviewToken();
    const now = new Date();
    await this.prisma.$transaction(async (tx) => {
      await tx.store.update({
        where: { consumer_id: consumerId },
        data: {
          preview_token_hash: hashPreviewToken(token),
          preview_token_created_at: now,
        },
      });
      await writeStoreAudit(tx, {
        consumerId,
        userId: actor.userId,
        ip: actor.ip,
        action: 'preview.created',
        entity: 'store',
      });
    });
    const primary = await this.prisma.storeDomain.findFirst({
      where: { consumer_id: consumerId, is_primary: true },
      select: { hostname: true },
    });
    return { token, host: primary?.hostname ?? null, created_at: now };
  }

  async revokePreview(consumerId: number, actor: StoreActor) {
    await this.store.ensureStore(consumerId);
    await this.prisma.$transaction(async (tx) => {
      await tx.store.update({
        where: { consumer_id: consumerId },
        data: { preview_token_hash: null, preview_token_created_at: null },
      });
      await writeStoreAudit(tx, {
        consumerId,
        userId: actor.userId,
        ip: actor.ip,
        action: 'preview.revoked',
        entity: 'store',
      });
    });
    return this.get(consumerId);
  }
}
