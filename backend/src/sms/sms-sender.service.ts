import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, SmsSenderAssignment, SmsSenderId } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { SmsSender, SmsTransactionType } from './sms.types';

export type SenderResolution =
  | { ok: true; sender: SmsSender }
  | { ok: false; reason: 'sender_not_allowed' | 'no_sender' };

export interface SenderView {
  id: number;
  sender: string;
  masked: boolean;
  shared: boolean;
  active: boolean;
  note: string | null;
}

export interface ShopSenderView extends SenderView {
  /** `shared` IDs are open to every shop and are not assigned */
  assigned: boolean;
  defaultTransactional: boolean;
  defaultPromotional: boolean;
}

/** A brand name: 2 to 11 characters (PLAN 22.3) */
const MASKED_SENDER = /^[A-Za-z0-9][A-Za-z0-9 ._-]{1,10}$/;
/** A numeric sender, digits only after a leading plus is dropped */
const NUMERIC_SENDER = /^\d{5,15}$/;

/** Checks and normalises a sender ID as the super-admin enters it */
export function normalizeSenderId(raw: string, masked: boolean): string {
  const value = raw.trim();
  if (masked) {
    if (!MASKED_SENDER.test(value)) {
      throw new BadRequestException(
        'A masked sender ID is a brand name of 2 to 11 letters, digits, spaces, dots, dashes or underscores.',
      );
    }
    return value;
  }
  const digits = value.replace(/^\+/, '');
  if (!NUMERIC_SENDER.test(digits)) {
    throw new BadRequestException(
      'A non-masked sender ID is a number of 5 to 15 digits.',
    );
  }
  return digits;
}

const view = (row: SmsSenderId): SenderView => ({
  id: row.id,
  sender: row.sender,
  masked: row.masked,
  shared: row.shared,
  active: row.active,
  note: row.note,
});

/**
 * Sender IDs (PLAN section 22.3). Super-admin keeps the list of IDs that exist on our MiMSMS account and assigns them to
 * shops. A shop can send only from an ID assigned to it, or from a `shared` non-masked ID that every shop may use; the
 * server decides, never the caller. The masked flag is a fact about the ID, so the price route cannot be chosen by the
 * caller either.
 */
@Injectable()
export class SmsSenderService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Which sender a message goes out under. `requested` names one explicitly (it must be allowed for the shop); without
   * it the shop's default for the message type applies, then a shared ID. `devFallback` is the configured default sender,
   * passed only when the provider is the in-memory mock so development keeps working without any setup.
   */
  async resolve(
    consumerId: number,
    type: SmsTransactionType,
    requested?: string,
    devFallback?: string | null,
  ): Promise<SenderResolution> {
    const [assignments, shared] = await Promise.all([
      this.prisma.smsSenderAssignment.findMany({
        where: { consumer_id: consumerId, sender: { active: true } },
        include: { sender: true },
        orderBy: { id: 'asc' },
      }),
      this.prisma.smsSenderId.findMany({
        where: { shared: true, active: true },
        orderBy: { id: 'asc' },
      }),
    ]);
    const asSender = (row: SmsSenderId): SmsSender => ({
      id: row.sender,
      masked: row.masked,
    });
    if (requested !== undefined) {
      const wanted = requested.trim();
      const hit =
        assignments.find((entry) => entry.sender.sender === wanted)?.sender ??
        shared.find((entry) => entry.sender === wanted);
      return hit
        ? { ok: true, sender: asSender(hit) }
        : { ok: false, reason: 'sender_not_allowed' };
    }
    const preferred = assignments.find((entry) =>
      type === 'T' ? entry.default_transactional : entry.default_promotional,
    )?.sender;
    const chosen = preferred ?? shared[0];
    if (chosen) return { ok: true, sender: asSender(chosen) };
    if (devFallback) {
      return { ok: true, sender: { id: devFallback, masked: false } };
    }
    return { ok: false, reason: 'no_sender' };
  }

  // ------------------------------------------------------------ super-admin

  async list(): Promise<(SenderView & { shops: number[] })[]> {
    const rows = await this.prisma.smsSenderId.findMany({
      orderBy: { id: 'asc' },
      include: { assignments: { select: { consumer_id: true } } },
    });
    return rows.map((row) => ({
      ...view(row),
      shops: row.assignments.map((entry) => entry.consumer_id),
    }));
  }

  async create(
    input: {
      sender: string;
      masked: boolean;
      shared?: boolean;
      note?: string | null;
    },
    adminId: number,
  ): Promise<SenderView> {
    const sender = normalizeSenderId(input.sender, input.masked);
    if (input.shared && input.masked) {
      throw new BadRequestException(
        'A masked sender ID belongs to one shop, so it cannot be shared.',
      );
    }
    try {
      const row = await this.prisma.$transaction(async (tx) => {
        const created = await tx.smsSenderId.create({
          data: {
            sender,
            masked: input.masked,
            shared: input.shared ?? false,
            note: input.note?.trim() || null,
            created_by_admin_id: adminId,
          },
        });
        await tx.smsAdminAudit.create({
          data: {
            actor_admin_id: adminId,
            action: 'sender.create',
            details: {
              sender,
              masked: input.masked,
              shared: input.shared ?? false,
            },
          },
        });
        return created;
      });
      return view(row);
    } catch (error) {
      if (isUnique(error)) {
        throw new ConflictException('That sender ID is already in the list.');
      }
      throw error;
    }
  }

  async setActive(
    senderRefId: number,
    active: boolean,
    adminId: number,
  ): Promise<SenderView> {
    const row = await this.prisma.$transaction(async (tx) => {
      const existing = await tx.smsSenderId.findUnique({
        where: { id: senderRefId },
      });
      if (!existing) throw new NotFoundException('Sender ID not found.');
      const updated = await tx.smsSenderId.update({
        where: { id: senderRefId },
        data: { active },
      });
      await tx.smsAdminAudit.create({
        data: {
          actor_admin_id: adminId,
          action: active ? 'sender.enable' : 'sender.disable',
          details: { sender: existing.sender },
        },
      });
      return updated;
    });
    return view(row);
  }

  /** What a shop has been given, plus the shared IDs (which it may use without an assignment) */
  async listForShop(consumerId: number): Promise<ShopSenderView[]> {
    const [assignments, shared] = await Promise.all([
      this.prisma.smsSenderAssignment.findMany({
        where: { consumer_id: consumerId },
        include: { sender: true },
        orderBy: { id: 'asc' },
      }),
      this.prisma.smsSenderId.findMany({
        where: { shared: true },
        orderBy: { id: 'asc' },
      }),
    ]);
    return [
      ...assignments.map((entry) => ({
        ...view(entry.sender),
        assigned: true,
        defaultTransactional: entry.default_transactional,
        defaultPromotional: entry.default_promotional,
      })),
      ...shared.map((row) => ({
        ...view(row),
        assigned: false,
        defaultTransactional: false,
        defaultPromotional: false,
      })),
    ];
  }

  async assign(
    consumerId: number,
    senderRefId: number,
    defaults: { transactional?: boolean; promotional?: boolean },
    adminId: number,
  ): Promise<ShopSenderView[]> {
    try {
      await this.prisma.$transaction(async (tx) => {
        await this.assignIn(tx, consumerId, senderRefId, defaults, adminId);
      });
    } catch (error) {
      if (isUnique(error)) {
        throw new ConflictException(
          'A masked sender ID can belong to one shop only, and it is already assigned.',
        );
      }
      throw error;
    }
    return this.listForShop(consumerId);
  }

  /** Assigns inside the caller's transaction (also used when a masking request is approved) */
  async assignIn(
    tx: Prisma.TransactionClient,
    consumerId: number,
    senderRefId: number,
    defaults: { transactional?: boolean; promotional?: boolean },
    adminId: number,
  ): Promise<SmsSenderAssignment> {
    const [consumer, sender] = await Promise.all([
      tx.consumer.findUnique({
        where: { id: consumerId },
        select: { id: true },
      }),
      tx.smsSenderId.findUnique({ where: { id: senderRefId } }),
    ]);
    if (!consumer) throw new NotFoundException('Shop not found.');
    if (!sender) throw new NotFoundException('Sender ID not found.');
    if (!sender.active) {
      throw new BadRequestException('That sender ID is switched off.');
    }
    if (sender.shared) {
      throw new BadRequestException(
        'A shared sender ID is open to every shop; it is not assigned.',
      );
    }
    // One default per type per shop: setting one clears the previous holder
    if (defaults.transactional) {
      await tx.smsSenderAssignment.updateMany({
        where: { consumer_id: consumerId, default_transactional: true },
        data: { default_transactional: false },
      });
    }
    if (defaults.promotional) {
      await tx.smsSenderAssignment.updateMany({
        where: { consumer_id: consumerId, default_promotional: true },
        data: { default_promotional: false },
      });
    }
    const flags = {
      ...(defaults.transactional === undefined
        ? {}
        : { default_transactional: defaults.transactional }),
      ...(defaults.promotional === undefined
        ? {}
        : { default_promotional: defaults.promotional }),
    };
    const row = await tx.smsSenderAssignment.upsert({
      where: {
        consumer_id_sender_ref_id: {
          consumer_id: consumerId,
          sender_ref_id: senderRefId,
        },
      },
      update: { ...flags, assigned_by_admin_id: adminId },
      create: {
        consumer_id: consumerId,
        sender_ref_id: senderRefId,
        masked: sender.masked,
        ...flags,
        assigned_by_admin_id: adminId,
      },
    });
    await tx.smsAdminAudit.create({
      data: {
        actor_admin_id: adminId,
        action: 'sender.assign',
        consumer_id: consumerId,
        details: { sender: sender.sender, ...defaults },
      },
    });
    return row;
  }

  async unassign(
    consumerId: number,
    senderRefId: number,
    adminId: number,
  ): Promise<ShopSenderView[]> {
    await this.prisma.$transaction(async (tx) => {
      const existing = await tx.smsSenderAssignment.findUnique({
        where: {
          consumer_id_sender_ref_id: {
            consumer_id: consumerId,
            sender_ref_id: senderRefId,
          },
        },
        include: { sender: true },
      });
      if (!existing) throw new NotFoundException('Assignment not found.');
      await tx.smsSenderAssignment.delete({ where: { id: existing.id } });
      await tx.smsAdminAudit.create({
        data: {
          actor_admin_id: adminId,
          action: 'sender.unassign',
          consumer_id: consumerId,
          details: { sender: existing.sender.sender },
        },
      });
    });
    return this.listForShop(consumerId);
  }
}

function isUnique(error: unknown): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === 'P2002'
  );
}
