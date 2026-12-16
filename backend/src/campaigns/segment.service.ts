import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { normalizeBdMobile } from '../sms/sms-phone';
import {
  AudienceRow,
  parseSegmentFilter,
  segmentConditions,
  SegmentFilter,
  STATS_JOIN,
} from './segment-filter';

export interface SegmentView {
  id: number;
  name: string;
  filter: SegmentFilter;
  created_at: Date;
  updated_at: Date;
}

export interface AudiencePage {
  rows: AudienceRow[];
  /** Pass this to the next call; null when there is no more */
  next_cursor: number | null;
}

const DIGITS = Prisma.sql`regexp_replace(c.phone, '[^0-9]', '', 'g')`;
/** Customers with a Bangladeshi mobile (the same shape `normalizeBdMobile` accepts) and not on the shop's opt-out list */
const SENDABLE = Prisma.sql`${DIGITS} ~ '^(88)?01[3-9][0-9]{8}$'
  AND NOT EXISTS (SELECT 1 FROM sms_opt_outs o WHERE o.consumer_id = c.consumer_id AND o.phone = '88' || right(${DIGITS}, 11))`;

/**
 * Customers with a plausible email address who are not on the shop's email opt-out list and not on the platform's suppression
 * list (a permanent bounce or a spam complaint): who an email campaign may reach (D-112).
 */
const EMAIL = Prisma.sql`lower(btrim(c.email))`;
const EMAIL_SENDABLE = Prisma.sql`c.email IS NOT NULL
  AND ${EMAIL} ~ '^[^[:space:]@<>"]+@[^[:space:]@<>"]+[.][^[:space:]@<>"]{2,}$'
  AND NOT EXISTS (SELECT 1 FROM email_opt_outs o WHERE o.consumer_id = c.consumer_id AND o.email = ${EMAIL})
  AND NOT EXISTS (SELECT 1 FROM email_suppressions x WHERE x.email = ${EMAIL})`;

export interface EmailAudienceRow extends AudienceRow {
  email: string;
}

export interface EmailAudiencePage {
  rows: EmailAudienceRow[];
  next_cursor: number | null;
}

const view = (row: {
  id: number;
  name: string;
  filter: Prisma.JsonValue;
  created_at: Date;
  updated_at: Date;
}): SegmentView => ({
  id: row.id,
  name: row.name,
  filter: row.filter as unknown as SegmentFilter,
  created_at: row.created_at,
  updated_at: row.updated_at,
});

const isUnique = (error: unknown) =>
  error instanceof Prisma.PrismaClientKnownRequestError &&
  error.code === 'P2002';

/** Saved audiences and the query that turns a filter into people (PLAN section 23.3) */
@Injectable()
export class SegmentService {
  constructor(private readonly prisma: PrismaService) {}

  async list(consumerId: number): Promise<SegmentView[]> {
    const rows = await this.prisma.segment.findMany({
      where: { consumer_id: consumerId },
      orderBy: { name: 'asc' },
    });
    return rows.map(view);
  }

  async get(consumerId: number, id: number): Promise<SegmentView> {
    const row = await this.prisma.segment.findFirst({
      where: { id, consumer_id: consumerId },
    });
    if (!row) throw new NotFoundException('Audience not found.');
    return view(row);
  }

  async create(
    consumerId: number,
    userId: number | null,
    input: { name: string; filter: unknown },
  ): Promise<SegmentView> {
    const filter = this.clean(input.filter);
    try {
      const row = await this.prisma.segment.create({
        data: {
          consumer_id: consumerId,
          name: input.name.trim(),
          filter: filter as unknown as Prisma.InputJsonValue,
          created_by_user_id: userId,
        },
      });
      return view(row);
    } catch (error) {
      if (isUnique(error)) {
        throw new ConflictException(
          'You already have an audience with that name.',
        );
      }
      throw error;
    }
  }

  async update(
    consumerId: number,
    id: number,
    input: { name?: string; filter?: unknown },
  ): Promise<SegmentView> {
    await this.get(consumerId, id);
    const data: Prisma.SegmentUpdateInput = {};
    if (input.name !== undefined) data.name = input.name.trim();
    if (input.filter !== undefined) {
      data.filter = this.clean(
        input.filter,
      ) as unknown as Prisma.InputJsonValue;
    }
    try {
      const row = await this.prisma.segment.update({ where: { id }, data });
      return view(row);
    } catch (error) {
      if (isUnique(error)) {
        throw new ConflictException(
          'You already have an audience with that name.',
        );
      }
      throw error;
    }
  }

  /** An audience a live campaign or automation uses cannot be deleted */
  async remove(consumerId: number, id: number): Promise<void> {
    await this.get(consumerId, id);
    const [campaigns, automations] = await Promise.all([
      this.prisma.campaign.count({
        where: {
          consumer_id: consumerId,
          segment_id: id,
          status: { in: ['SCHEDULED', 'RUNNING', 'PAUSED'] },
        },
      }),
      this.prisma.automation.count({
        where: { consumer_id: consumerId, segment_id: id, status: 'ACTIVE' },
      }),
    ]);
    if (campaigns || automations) {
      throw new ConflictException(
        'This audience is used by a running or scheduled campaign or an active automation. Stop it first.',
      );
    }
    await this.prisma.segment.delete({ where: { id } });
  }

  /** Validates a filter from the screen; throws one readable message */
  clean(raw: unknown): SegmentFilter {
    const { filter, problems } = parseSegmentFilter(raw);
    if (!filter) throw new BadRequestException(problems.join(' '));
    return filter;
  }

  /** How many people a filter reaches now (a valid mobile, not opted out), plus how many it holds back */
  async count(
    consumerId: number,
    filter: SegmentFilter,
    now: Date = new Date(),
  ): Promise<{ reachable: number; opted_out: number }> {
    if (filter.mode === 'LIST') {
      const phones = filter.phones ?? [];
      const out = await this.prisma.smsOptOut.count({
        where: { consumer_id: consumerId, phone: { in: phones } },
      });
      return { reachable: phones.length - out, opted_out: out };
    }
    const conditions = Prisma.join(
      [
        Prisma.sql`c.consumer_id = ${consumerId}`,
        ...segmentConditions(filter, now),
      ],
      ' AND ',
    );
    const [row] = await this.prisma.$queryRaw<
      { reachable: bigint; opted_out: bigint }[]
    >(Prisma.sql`
      SELECT COUNT(*) FILTER (WHERE NOT EXISTS (SELECT 1 FROM sms_opt_outs o WHERE o.consumer_id = c.consumer_id AND o.phone = '88' || right(${DIGITS}, 11))) AS reachable,
             COUNT(*) FILTER (WHERE EXISTS (SELECT 1 FROM sms_opt_outs o WHERE o.consumer_id = c.consumer_id AND o.phone = '88' || right(${DIGITS}, 11))) AS opted_out
        FROM customers c ${STATS_JOIN}
       WHERE ${DIGITS} ~ '^(88)?01[3-9][0-9]{8}$' AND ${conditions}`);
    return {
      reachable: Number(row.reachable),
      opted_out: Number(row.opted_out),
    };
  }

  /**
   * The next page of an audience. `cursor` is the last customer id handled (FILTER) or how many listed numbers were handled
   * (LIST); a campaign run stores it, so a restart carries on where it stopped.
   */
  async audience(
    consumerId: number,
    filter: SegmentFilter | null,
    cursor: number,
    limit: number,
    now: Date = new Date(),
  ): Promise<AudiencePage> {
    if (filter?.mode === 'LIST') {
      const phones = filter.phones ?? [];
      const slice = phones.slice(cursor, cursor + limit);
      const customers = await this.prisma.customer.findMany({
        where: {
          consumer_id: consumerId,
          phone: { in: slice.flatMap(localForms) },
        },
        select: { id: true, name: true, phone: true },
      });
      const byPhone = new Map(customers.map((c) => [c.phone, c]));
      const rows: AudienceRow[] = slice.map((phone) => {
        const known = localForms(phone)
          .map((form) => byPhone.get(form))
          .find(Boolean);
        return {
          customer_id: known?.id ?? null,
          name: known?.name ?? null,
          phone,
          points: 0,
          due: 0,
          last_purchase: null,
        };
      });
      const next = cursor + slice.length;
      return { rows, next_cursor: next < phones.length ? next : null };
    }
    const conditions = Prisma.join(
      [
        Prisma.sql`c.consumer_id = ${consumerId}`,
        Prisma.sql`c.id > ${cursor}`,
        ...(filter ? segmentConditions(filter, now) : []),
      ],
      ' AND ',
    );
    const found = await this.prisma.$queryRaw<
      {
        customer_id: number;
        name: string;
        phone: string;
        points: number;
        due: Prisma.Decimal;
        last_purchase: Date | null;
      }[]
    >(Prisma.sql`
      SELECT c.id AS customer_id, c.name, c.phone, COALESCE(rp.total_points, 0)::int AS points,
             COALESCE(st.due, 0) AS due, st.last_at AS last_purchase
        FROM customers c ${STATS_JOIN}
       WHERE ${SENDABLE} AND ${conditions}
       ORDER BY c.id
       LIMIT ${limit + 1}`);
    const page = found.slice(0, limit);
    return {
      rows: page.map((row) => ({
        customer_id: row.customer_id,
        name: row.name,
        phone: row.phone,
        points: row.points,
        due: Number(row.due),
        last_purchase: row.last_purchase,
      })),
      next_cursor:
        found.length > limit ? page[page.length - 1].customer_id : null,
    };
  }

  /**
   * How many people an email campaign reaches now, and how many the filter holds back: no address (or a broken one), an
   * unsubscribe, or an address that bounced or complained. A pasted list of phone numbers has no addresses, so it reaches nobody.
   */
  async emailCount(
    consumerId: number,
    filter: SegmentFilter | null,
    now: Date = new Date(),
  ): Promise<{ reachable: number; held_back: number }> {
    if (filter?.mode === 'LIST') return { reachable: 0, held_back: 0 };
    const conditions = Prisma.join(
      [
        Prisma.sql`c.consumer_id = ${consumerId}`,
        ...(filter ? segmentConditions(filter, now) : []),
      ],
      ' AND ',
    );
    const [row] = await this.prisma.$queryRaw<
      { reachable: bigint; held_back: bigint }[]
    >(Prisma.sql`
      SELECT COUNT(*) FILTER (WHERE ${EMAIL_SENDABLE}) AS reachable,
             COUNT(*) FILTER (WHERE c.email IS NOT NULL AND btrim(c.email) <> '' AND NOT (${EMAIL_SENDABLE})) AS held_back
        FROM customers c ${STATS_JOIN}
       WHERE ${conditions}`);
    return {
      reachable: Number(row.reachable),
      held_back: Number(row.held_back),
    };
  }

  /** The next page of an email campaign's audience (keyset by customer id, like `audience`) */
  async emailAudience(
    consumerId: number,
    filter: SegmentFilter | null,
    cursor: number,
    limit: number,
    now: Date = new Date(),
  ): Promise<EmailAudiencePage> {
    if (filter?.mode === 'LIST') return { rows: [], next_cursor: null };
    const conditions = Prisma.join(
      [
        Prisma.sql`c.consumer_id = ${consumerId}`,
        Prisma.sql`c.id > ${cursor}`,
        ...(filter ? segmentConditions(filter, now) : []),
      ],
      ' AND ',
    );
    const found = await this.prisma.$queryRaw<
      {
        customer_id: number;
        name: string;
        phone: string;
        email: string;
        points: number;
        due: Prisma.Decimal;
        last_purchase: Date | null;
      }[]
    >(Prisma.sql`
      SELECT c.id AS customer_id, c.name, c.phone, ${EMAIL} AS email, COALESCE(rp.total_points, 0)::int AS points,
             COALESCE(st.due, 0) AS due, st.last_at AS last_purchase
        FROM customers c ${STATS_JOIN}
       WHERE ${EMAIL_SENDABLE} AND ${conditions}
       ORDER BY c.id
       LIMIT ${limit + 1}`);
    const page = found.slice(0, limit);
    return {
      rows: page.map((row) => ({
        customer_id: row.customer_id,
        name: row.name,
        phone: row.phone,
        email: row.email,
        points: row.points,
        due: Number(row.due),
        last_purchase: row.last_purchase,
      })),
      next_cursor:
        found.length > limit ? page[page.length - 1].customer_id : null,
    };
  }

  /** One customer with the numbers the message variables need; null when the customer is gone */
  async person(
    consumerId: number,
    customerId: number,
  ): Promise<AudienceRow | null> {
    const [row] = await this.prisma.$queryRaw<
      {
        customer_id: number;
        name: string;
        phone: string;
        points: number;
        due: Prisma.Decimal;
        last_purchase: Date | null;
      }[]
    >(Prisma.sql`
      SELECT c.id AS customer_id, c.name, c.phone, COALESCE(rp.total_points, 0)::int AS points,
             COALESCE(st.due, 0) AS due, st.last_at AS last_purchase
        FROM customers c ${STATS_JOIN}
       WHERE c.consumer_id = ${consumerId} AND c.id = ${customerId}`);
    return row
      ? {
          customer_id: row.customer_id,
          name: row.name,
          phone: row.phone,
          points: row.points,
          due: Number(row.due),
          last_purchase: row.last_purchase,
        }
      : null;
  }

  /** Whether one customer is in a filter's audience (an automation that is limited to a segment asks this before sending) */
  async matches(
    consumerId: number,
    filter: SegmentFilter,
    customerId: number,
    now: Date = new Date(),
  ): Promise<boolean> {
    if (filter.mode === 'LIST') {
      const customer = await this.prisma.customer.findFirst({
        where: { id: customerId, consumer_id: consumerId },
        select: { phone: true },
      });
      const phone = customer ? normalizeBdMobile(customer.phone) : null;
      return phone !== null && (filter.phones ?? []).includes(phone);
    }
    const conditions = Prisma.join(
      [
        Prisma.sql`c.consumer_id = ${consumerId}`,
        Prisma.sql`c.id = ${customerId}`,
        ...segmentConditions(filter, now),
      ],
      ' AND ',
    );
    const [row] = await this.prisma.$queryRaw<{ n: bigint }[]>(
      Prisma.sql`SELECT COUNT(*) AS n FROM customers c ${STATS_JOIN} WHERE ${conditions}`,
    );
    return Number(row.n) > 0;
  }
}

/** The ways a stored customer phone may be written for a normalised `8801XXXXXXXXX` number */
function localForms(normalized: string): string[] {
  const national = normalized.slice(2);
  return [national, normalized, `+${normalized}`];
}
