import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  MaskingDocumentKind,
  MaskingRequestStatus,
  Prisma,
} from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { SmsCreditService } from './sms-credit.service';
import { formatTaka } from './sms-routes';
import { SmsSenderService, normalizeSenderId } from './sms-sender.service';

/** The one fee kept in the table today (PLAN 27.4 Q8): what a shop pays when it asks for a masked sender ID. Default 0. */
export const MASKING_SETUP_FEE = 'MASKING_SETUP';

export const MASKING_DOCUMENT_KINDS: readonly MaskingDocumentKind[] = [
  'TRADE_LICENCE',
  'NID_PASSPORT',
  'BIN_TIN',
  'SIGNED_FORM',
];

/** Where a shop's masking documents may live: the shop's own signed-upload folder (see UPLOAD_PURPOSES.masking_document) */
export const maskingDocumentFolder = (consumerId: number) =>
  `consumers/${consumerId}/masking-documents`;

export interface MaskingDocumentInput {
  kind: MaskingDocumentKind;
  url: string;
  public_id?: string;
}

const OPEN: MaskingRequestStatus[] = ['SUBMITTED', 'FORWARDED'];

type RequestWithDocs = Prisma.SmsMaskingRequestGetPayload<{
  include: { documents: true; sender: true };
}>;

const present = (row: RequestWithDocs) => ({
  id: row.id,
  consumerId: row.consumer_id,
  brandName: row.brand_name,
  status: row.status,
  feePoisha: row.fee_poisha,
  note: row.note,
  adminNote: row.admin_note,
  rejectReason: row.reject_reason,
  forwardedAt: row.forwarded_at,
  decidedAt: row.decided_at,
  sender: row.sender?.sender ?? null,
  createdAt: row.created_at,
  documents: row.documents.map((doc) => ({
    kind: doc.kind,
    url: doc.url,
    publicId: doc.public_id,
  })),
});

/** True when `url` is an image Cloudinary hosts inside this shop's masking-documents folder */
export function isShopDocumentUrl(url: string, consumerId: number): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  return (
    parsed.protocol === 'https:' &&
    parsed.hostname === 'res.cloudinary.com' &&
    parsed.pathname.includes(`/${maskingDocumentFolder(consumerId)}/`)
  );
}

/**
 * The masking-request flow of PLAN sections 22.3 and 27.4 Q8. The shop submits a brand name with the four documents MiMSMS
 * needs (uploaded through a signed Cloudinary upload scoped to the shop's folder). Super-admin forwards them to MiMSMS and
 * records the answer; on approval the brand name is added to the sender list and assigned to the shop. The setup fee is a
 * price-table entry (default 0), taken through the credit ledger on submit and returned if the request is rejected or
 * cancelled. Every step writes the admin audit.
 */
@Injectable()
export class SmsMaskingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly credit: SmsCreditService,
    private readonly senders: SmsSenderService,
  ) {}

  // ------------------------------------------------------------------ fees

  async fees() {
    const rows = await this.prisma.smsServiceFee.findMany();
    const masking = rows.find((row) => row.code === MASKING_SETUP_FEE);
    return [
      { code: MASKING_SETUP_FEE, amountPoisha: masking?.amount_poisha ?? 0 },
    ];
  }

  async setFee(code: string, amountPoisha: number, adminId: number) {
    if (code !== MASKING_SETUP_FEE) {
      throw new NotFoundException('Unknown fee.');
    }
    if (
      !Number.isInteger(amountPoisha) ||
      amountPoisha < 0 ||
      amountPoisha > 100_000_000
    ) {
      throw new BadRequestException(
        'The fee must be a whole number of poisha, 0 or more.',
      );
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.smsServiceFee.upsert({
        where: { code },
        update: { amount_poisha: amountPoisha, updated_by_admin_id: adminId },
        create: {
          code,
          amount_poisha: amountPoisha,
          updated_by_admin_id: adminId,
        },
      });
      await tx.smsAdminAudit.create({
        data: {
          actor_admin_id: adminId,
          action: 'fee.set',
          details: { code, amount_poisha: amountPoisha },
        },
      });
    });
    return this.fees();
  }

  // ------------------------------------------------------------------ shop

  async submit(
    consumerId: number,
    userId: number | null,
    input: {
      brandName: string;
      note?: string | null;
      documents: MaskingDocumentInput[];
    },
  ) {
    const brand = normalizeSenderId(input.brandName, true);
    const kinds = new Set(input.documents.map((doc) => doc.kind));
    const missing = MASKING_DOCUMENT_KINDS.filter((kind) => !kinds.has(kind));
    if (missing.length || input.documents.length !== kinds.size) {
      throw new BadRequestException(
        missing.length
          ? `Upload all four documents. Missing: ${missing.join(', ')}.`
          : 'Send each document once.',
      );
    }
    for (const doc of input.documents) {
      if (!isShopDocumentUrl(doc.url, consumerId)) {
        throw new BadRequestException(
          'Documents must be uploaded through PosBuzz into your own shop folder.',
        );
      }
      if (
        doc.public_id !== undefined &&
        !doc.public_id.startsWith(`${maskingDocumentFolder(consumerId)}/`)
      ) {
        throw new BadRequestException(
          'A document reference does not belong to your shop.',
        );
      }
    }
    const taken = await this.prisma.smsSenderId.findFirst({
      where: { sender: { equals: brand, mode: 'insensitive' } },
      select: { id: true },
    });
    if (taken) {
      throw new ConflictException('That sender ID already exists.');
    }
    const [fee] = await this.fees();
    try {
      const created = await this.prisma.$transaction(async (tx) => {
        const request = await tx.smsMaskingRequest.create({
          data: {
            consumer_id: consumerId,
            brand_name: brand,
            fee_poisha: fee.amountPoisha,
            note: input.note?.trim() || null,
            requested_by_user_id: userId,
            documents: {
              create: input.documents.map((doc) => ({
                kind: doc.kind,
                url: doc.url,
                public_id: doc.public_id ?? null,
              })),
            },
          },
          include: { documents: true, sender: true },
        });
        if (fee.amountPoisha > 0) {
          const paid = await this.credit.chargeFee(tx, {
            consumerId,
            amountPoisha: fee.amountPoisha,
            note: `Masked sender ID setup fee: ${brand}`,
            idempotencyKey: `masking:${request.id}:fee`,
          });
          if (!paid) {
            throw new BadRequestException(
              `The setup fee is ${formatTaka(fee.amountPoisha)}. Add SMS credit first.`,
            );
          }
        }
        await tx.smsAdminAudit.create({
          data: {
            actor_admin_id: null,
            action: 'masking.submit',
            consumer_id: consumerId,
            details: {
              request_id: request.id,
              brand,
              fee_poisha: fee.amountPoisha,
              user_id: userId,
            },
          },
        });
        return request;
      });
      return present(created);
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException(
          'You already have an open request for that brand name.',
        );
      }
      throw error;
    }
  }

  async listForShop(consumerId: number) {
    const rows = await this.prisma.smsMaskingRequest.findMany({
      where: { consumer_id: consumerId },
      include: { documents: true, sender: true },
      orderBy: { id: 'desc' },
    });
    return rows.map(present);
  }

  async getForShop(consumerId: number, id: number) {
    const row = await this.prisma.smsMaskingRequest.findFirst({
      where: { id, consumer_id: consumerId },
      include: { documents: true, sender: true },
    });
    if (!row) throw new NotFoundException('Request not found.');
    return present(row);
  }

  /** A shop can withdraw a request until super-admin has forwarded it; the fee comes back */
  async cancel(consumerId: number, id: number) {
    await this.getForShop(consumerId, id);
    await this.prisma.$transaction(async (tx) => {
      const moved = await tx.smsMaskingRequest.updateMany({
        where: { id, consumer_id: consumerId, status: 'SUBMITTED' },
        data: { status: 'CANCELLED', decided_at: new Date() },
      });
      if (!moved.count) {
        throw new ConflictException(
          'Only a request that has not been forwarded yet can be cancelled.',
        );
      }
      const row = await tx.smsMaskingRequest.findUniqueOrThrow({
        where: { id },
      });
      await this.refund(tx, row, 'cancelled');
      await tx.smsAdminAudit.create({
        data: {
          actor_admin_id: null,
          action: 'masking.cancel',
          consumer_id: consumerId,
          details: { request_id: id },
        },
      });
    });
    return this.getForShop(consumerId, id);
  }

  // ----------------------------------------------------------- super-admin

  async listAll(status?: MaskingRequestStatus) {
    const rows = await this.prisma.smsMaskingRequest.findMany({
      where: status ? { status } : {},
      include: { documents: true, sender: true },
      orderBy: { id: 'desc' },
      take: 200,
    });
    return rows.map(present);
  }

  async getAny(id: number) {
    const row = await this.prisma.smsMaskingRequest.findUnique({
      where: { id },
      include: { documents: true, sender: true },
    });
    if (!row) throw new NotFoundException('Request not found.');
    return present(row);
  }

  /** The admin has sent the documents to MiMSMS */
  async forward(id: number, adminId: number, note?: string | null) {
    await this.prisma.$transaction(async (tx) => {
      const moved = await tx.smsMaskingRequest.updateMany({
        where: { id, status: 'SUBMITTED' },
        data: {
          status: 'FORWARDED',
          forwarded_at: new Date(),
          admin_note: note?.trim() || null,
        },
      });
      if (!moved.count) {
        throw new ConflictException(
          'Only a submitted request can be forwarded.',
        );
      }
      const row = await tx.smsMaskingRequest.findUniqueOrThrow({
        where: { id },
      });
      await tx.smsAdminAudit.create({
        data: {
          actor_admin_id: adminId,
          action: 'masking.forward',
          consumer_id: row.consumer_id,
          details: { request_id: id },
        },
      });
    });
    return this.getAny(id);
  }

  /**
   * MiMSMS approved it: the brand name joins the sender list and is assigned to the shop (optionally as its default).
   * `sender` may differ from the requested brand if MiMSMS approved a variant.
   */
  async approve(
    id: number,
    adminId: number,
    options: {
      sender?: string;
      note?: string | null;
      defaultTransactional?: boolean;
      defaultPromotional?: boolean;
    } = {},
  ) {
    try {
      await this.prisma.$transaction(async (tx) => {
        const request = await tx.smsMaskingRequest.findUnique({
          where: { id },
        });
        if (!request) throw new NotFoundException('Request not found.');
        const sender = normalizeSenderId(
          options.sender ?? request.brand_name,
          true,
        );
        const moved = await tx.smsMaskingRequest.updateMany({
          where: { id, status: 'FORWARDED' },
          data: {
            status: 'APPROVED',
            decided_at: new Date(),
            decided_by_admin_id: adminId,
            admin_note: options.note?.trim() || request.admin_note,
          },
        });
        if (!moved.count) {
          throw new ConflictException(
            'Forward the request to MiMSMS before approving it.',
          );
        }
        const created = await tx.smsSenderId.create({
          data: {
            sender,
            masked: true,
            created_by_admin_id: adminId,
            note: `Masking request ${id}`,
          },
        });
        await tx.smsMaskingRequest.update({
          where: { id },
          data: { sender_ref_id: created.id },
        });
        await this.senders.assignIn(
          tx,
          request.consumer_id,
          created.id,
          {
            transactional: options.defaultTransactional,
            promotional: options.defaultPromotional,
          },
          adminId,
        );
        await tx.smsAdminAudit.create({
          data: {
            actor_admin_id: adminId,
            action: 'masking.approve',
            consumer_id: request.consumer_id,
            details: { request_id: id, sender },
          },
        });
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException('That sender ID already exists.');
      }
      throw error;
    }
    return this.getAny(id);
  }

  async reject(id: number, adminId: number, reason: string) {
    if (!reason.trim()) {
      throw new BadRequestException('Give the shop a reason.');
    }
    await this.prisma.$transaction(async (tx) => {
      const moved = await tx.smsMaskingRequest.updateMany({
        where: { id, status: { in: OPEN } },
        data: {
          status: 'REJECTED',
          reject_reason: reason.trim(),
          decided_at: new Date(),
          decided_by_admin_id: adminId,
        },
      });
      if (!moved.count) {
        throw new ConflictException('This request is already closed.');
      }
      const row = await tx.smsMaskingRequest.findUniqueOrThrow({
        where: { id },
      });
      await this.refund(tx, row, 'rejected');
      await tx.smsAdminAudit.create({
        data: {
          actor_admin_id: adminId,
          action: 'masking.reject',
          consumer_id: row.consumer_id,
          details: { request_id: id, reason: reason.trim() },
        },
      });
    });
    return this.getAny(id);
  }

  private async refund(
    tx: Prisma.TransactionClient,
    request: { id: number; consumer_id: number; fee_poisha: number },
    why: string,
  ): Promise<void> {
    if (request.fee_poisha <= 0) return;
    await this.credit.refundFee(tx, {
      consumerId: request.consumer_id,
      amountPoisha: request.fee_poisha,
      note: `Masked sender ID setup fee returned (${why})`,
      idempotencyKey: `masking:${request.id}:refund`,
    });
  }
}
