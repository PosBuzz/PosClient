import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { lockDocumentNumbering } from '../common/utils/document-number-lock.util';
import { ConfigService } from '../config/config.service';
import { PromotionsService } from '../consumer/promotions/services/promotions.service';
import {
  OnlineOrderStockService,
  OnlineStockShortError,
} from '../consumer/sales/online-order-stock.service';
import { OutboxService } from '../outbox/outbox.service';
import { PrismaService } from '../prisma/prisma.service';
import { normalizeBdMobile } from '../sms/sms-phone';
import { LiveShop, StoreCatalogService } from './store-catalog.service';
import { StoreImage, toStoreImage } from './store-image';
import { OrderRequestDto } from './store-orders.dto';
import { money, QuoteResult, takaText, toPoisha } from './store-quote';
import { quoteResponse, StoreQuoteService } from './store-quote.service';
import { TurnstileService } from './turnstile.service';

/** The one answer to every fake-order control, so a visitor is never told which one fired (storefront-api.md 4.10) */
export const ORDER_REFUSED =
  'We could not place this order. Please call the shop.';
export const ORDER_IN_PROGRESS =
  'Your order is being placed. Please wait a moment.';
export const PHONE_INVALID =
  'Enter a Bangladesh mobile number, like 01712345678.';
export const PROMO_INVALID = 'That promo code is not valid.';
export const ORDER_NOT_FOUND =
  'We could not find that order. Check the number and phone.';

/** `W-1042`: web orders count up per shop from W-1001, apart from the POS numbers (`SAL-…`) but under the same numbering lock */
export const WEB_ORDER_FIRST = 1001;
const WEB_NUMBER = /^W-\d{1,9}$/;

const STATUS_LABELS = {
  PLACED: 'We received your order',
  CONFIRMED: 'Confirmed',
  OUT_FOR_DELIVERY: 'Out for delivery',
  DELIVERED: 'Delivered',
  CANCELLED: 'Cancelled',
} as const;
export type TrackStatus = keyof typeof STATUS_LABELS;

/** The customer-facing status of an internal one (Processing and Ready are still "Confirmed"; Returned reads as Cancelled) */
export function trackStatusOf(status: string | null): TrackStatus {
  switch (status) {
    case 'CONFIRMED':
    case 'PROCESSING':
    case 'READY':
      return 'CONFIRMED';
    case 'OUT_FOR_DELIVERY':
      return 'OUT_FOR_DELIVERY';
    case 'DELIVERED':
      return 'DELIVERED';
    case 'CANCELLED':
    case 'RETURNED':
      return 'CANCELLED';
    case 'PENDING':
    case null:
    default:
      return 'PLACED';
  }
}

const AREA_TEXT = {
  INSIDE_DHAKA: 'Inside Dhaka',
  OUTSIDE_DHAKA: 'Outside Dhaka',
} as const;

type Db = Prisma.TransactionClient | PrismaService;
const dec = (value: Prisma.Decimal | number | string) => toPoisha(value);

interface SavedLine {
  variant_id: number;
  quantity: number;
  unit_price: Prisma.Decimal;
  line_total: Prisma.Decimal;
  promotion_discount_amount: Prisma.Decimal;
  variant: {
    name: string;
    product: { id: number; name: string; web: { slug: string } | null };
  };
}

@Injectable()
export class StoreOrdersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly catalog: StoreCatalogService,
    private readonly quotes: StoreQuoteService,
    private readonly stock: OnlineOrderStockService,
    private readonly outbox: OutboxService,
    private readonly promotions: PromotionsService,
    private readonly turnstile: TurnstileService,
    private readonly config: ConfigService,
  ) {}

  /** The phone as stored (01XXXXXXXXX), or a plain 400 */
  nationalPhone(input: string): string {
    const international = normalizeBdMobile(input);
    if (!international) throw new BadRequestException(PHONE_INVALID);
    return international.slice(2);
  }

  /** `POST /public/store/orders`: 201 with the new order, or 200 with `replayed` when the key already placed it */
  async place(host: string, dto: OrderRequestDto, ip: string) {
    const shop = await this.catalog.liveShop(host);
    const phone = this.nationalPhone(dto.customer.phone);

    const earlier = await this.replay(shop, dto.idempotency_key, phone);
    if (earlier) return { created: false, body: earlier };

    // Fake-order controls: one neutral answer whichever fires
    if (!(await this.turnstile.verify(dto.turnstile_token, ip))) {
      throw new BadRequestException(ORDER_REFUSED);
    }
    if (await this.isBlocked(shop.consumerId, phone)) {
      throw new BadRequestException(ORDER_REFUSED);
    }
    if (dto.promo_code?.trim()) throw new BadRequestException(PROMO_INVALID);

    const input = {
      items: dto.items,
      area: dto.address.area,
      phone,
    };
    const quote = await this.quotes.price(shop, input);
    if (!quote.canOrder) throw new ConflictException(stockMessage(quote));

    let outcome: { saleId: number; replayed: boolean };
    try {
      outcome = await this.prisma.$transaction((tx) =>
        this.create(tx, shop, dto, phone, quote, ip),
      );
    } catch (error) {
      if (error instanceof OnlineStockShortError) {
        // Someone else bought the last ones since the quote: say what is true now
        const fresh = await this.quotes.price(shop, input);
        throw new ConflictException(
          fresh.canOrder
            ? 'An item in your cart has just sold out. Please update your cart.'
            : stockMessage(fresh),
        );
      }
      throw error;
    }
    if (outcome.replayed) {
      const again = await this.replay(shop, dto.idempotency_key, phone);
      if (again) return { created: false, body: again };
      throw new ConflictException(ORDER_IN_PROGRESS);
    }
    if (quote.promotionId) {
      await this.promotions.closePromotionIfExhausted(
        quote.promotionId,
        shop.consumerId,
      );
    }
    const placed = await this.prisma.sale.findUniqueOrThrow({
      where: { id: outcome.saleId },
      select: { created_at: true },
    });
    return {
      created: true,
      body: {
        order_number: await this.numberOf(outcome.saleId),
        status: 'PENDING' as const,
        placed_at: placed.created_at.toISOString(),
        ...quoteTotals(quote),
        lines: quoteResponse(quote).lines,
        payment_method: 'COD' as const,
        cod_amount: money(quote.total),
        invoice_url: null,
        replayed: false,
      },
    };
  }

  private async numberOf(saleId: number): Promise<string> {
    const sale = await this.prisma.sale.findUniqueOrThrow({
      where: { id: saleId },
      select: { sale_number: true },
    });
    return sale.sale_number;
  }

  private async create(
    tx: Prisma.TransactionClient,
    shop: LiveShop,
    dto: OrderRequestDto,
    phone: string,
    quote: QuoteResult,
    ip: string,
  ): Promise<{ saleId: number; replayed: boolean }> {
    const key = `web-order:${shop.consumerId}:${dto.idempotency_key}`;
    const [{ ok }] = await tx.$queryRaw<
      { ok: boolean }[]
    >`SELECT pg_try_advisory_xact_lock(hashtext(${key})) AS ok`;
    if (!ok) throw new ConflictException(ORDER_IN_PROGRESS);
    const existing = await tx.onlineOrderMeta.findUnique({
      where: {
        consumer_id_idempotency_key: {
          consumer_id: shop.consumerId,
          idempotency_key: dto.idempotency_key,
        },
      },
      select: { sale_id: true },
    });
    if (existing) return { saleId: existing.sale_id, replayed: true };

    await lockDocumentNumbering(tx, 'sale', shop.consumerId);
    const saleNumber = await this.nextNumber(tx, shop.consumerId);
    const customer = await this.findOrCreateCustomer(tx, shop.consumerId, {
      name: dto.customer.name,
      phone,
      email: dto.customer.email,
      address: dto.address.line,
    });

    const items = quote.lines.map((line) => {
      const afterDiscount = line.lineTotal - line.discount;
      return {
        variant_id: line.variantId,
        quantity: line.qty,
        unit_price: money(line.unitPrice),
        promotion_discount_amount: money(line.discount),
        applied_promotion_id:
          line.discount > 0 ? (quote.promotionId ?? null) : null,
        tax_amount: money(line.tax),
        line_total: money(afterDiscount),
      };
    });
    // The POS reads a sale as: price before tax and discount, less discount, plus tax, plus shipping
    const subtotal = quote.lines.reduce(
      (sum, line) => sum + (line.lineTotal - line.tax),
      0,
    );
    const consent = {
      terms: true,
      marketing: dto.consent.marketing === true,
      at: new Date().toISOString(),
    };
    const t = dto.tracking ?? {};
    const sale = await this.stock.placeOnlineOrder(tx, {
      consumerId: shop.consumerId,
      userId: null,
      sale: {
        sale_number: saleNumber,
        customer_id: customer.id,
        customer_name: dto.customer.name,
        customer_phone: phone,
        customer_email: dto.customer.email ?? null,
        promotion_id: quote.promotionId,
        price_type: 'regular',
        subtotal: money(subtotal),
        discount_amount: money(quote.discount),
        promotion_discount: money(quote.discount),
        shipping_cost: money(quote.delivery),
        tax_amount: money(quote.tax),
        total_amount: money(quote.total),
        payment_status: 'due',
        received_amount: 0,
        cod_amount: money(quote.total),
      },
      items,
      meta: {
        source: 'WEB',
        utm_source: t.utm_source ?? null,
        utm_medium: t.utm_medium ?? null,
        utm_campaign: t.utm_campaign ?? null,
        utm_term: t.utm_term ?? null,
        utm_content: t.utm_content ?? null,
        fbclid: t.fbclid ?? null,
        fbc: t.fbc ?? null,
        fbp: t.fbp ?? null,
        event_id: t.event_id ?? null,
        landing_path: t.landing_path ?? null,
        consent,
        payment_method: 'COD',
        idempotency_key: dto.idempotency_key,
        ship_address: dto.address.line,
        ship_area: dto.address.area,
        ship_district: dto.address.district ?? null,
        ship_note: dto.address.note ?? null,
      },
    });
    await this.outbox.record(tx, {
      consumerId: shop.consumerId,
      type: 'online_order.placed',
      aggregateId: sale.id,
      payload: {
        sale_id: sale.id,
        branch_id: sale.branch_id,
        customer_id: customer.id,
      },
      idempotencyKey: `online_order.placed:${sale.id}`,
    });
    await tx.storeAuditLog.create({
      data: {
        consumer_id: shop.consumerId,
        user_id: null,
        action: 'order.placed',
        entity: 'sale',
        entity_id: String(sale.id),
        diff: { sale_number: saleNumber, total: money(quote.total) },
        ip,
      },
    });
    return { saleId: sale.id, replayed: false };
  }

  private async nextNumber(
    tx: Prisma.TransactionClient,
    consumerId: number,
  ): Promise<string> {
    const [row] = await tx.$queryRaw<{ n: number | null }[]>`
      SELECT MAX(CAST(SUBSTRING("sale_number" FROM 3) AS INTEGER)) AS n FROM "sales"
      WHERE "consumer_id" = ${consumerId} AND "sale_number" ~ '^W-[0-9]{1,9}$'`;
    return `W-${(row?.n ?? WEB_ORDER_FIRST - 1) + 1}`;
  }

  /** The shop's customer with this mobile in any form staff may have typed it, else a new one (found by phone, PLAN 6) */
  private async findOrCreateCustomer(
    tx: Prisma.TransactionClient,
    consumerId: number,
    input: { name: string; phone: string; email?: string; address: string },
  ) {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`customer:${consumerId}:${input.phone}`}))`;
    const found = await tx.customer.findFirst({
      where: {
        consumer_id: consumerId,
        phone: { in: phoneForms(input.phone) },
      },
      orderBy: { id: 'asc' },
      select: { id: true },
    });
    if (found) return found;
    return tx.customer.create({
      data: {
        consumer_id: consumerId,
        name: input.name,
        phone: input.phone,
        email: input.email ?? null,
        address: input.address,
        customer_type: 'regular',
      },
      select: { id: true },
    });
  }

  private async isBlocked(consumerId: number, phone: string) {
    const row = await this.prisma.storeBlockedPhone.findFirst({
      where: { consumer_id: consumerId, phone: { in: phoneForms(phone) } },
      select: { id: true },
    });
    return row !== null;
  }

  /** The order a key already placed, for the same shop and phone; null when the key is new */
  private async replay(shop: LiveShop, key: string, phone: string) {
    const meta = await this.prisma.onlineOrderMeta.findUnique({
      where: {
        consumer_id_idempotency_key: {
          consumer_id: shop.consumerId,
          idempotency_key: key,
        },
      },
      select: { sale_id: true },
    });
    if (!meta) return null;
    const sale = await this.loadOrder(
      this.prisma,
      shop.consumerId,
      meta.sale_id,
    );
    // A key is one visitor's secret; another phone cannot read the order with it
    if (!sale || sale.customer_phone !== phone) {
      throw new BadRequestException(ORDER_REFUSED);
    }
    const lines = await this.lines(shop.consumerId, sale.items);
    return {
      order_number: sale.sale_number,
      status: 'PENDING' as const,
      placed_at: sale.created_at.toISOString(),
      lines: lines.map((line) => ({
        ...line.out,
        product_slug: line.slug,
        available: true,
        max_qty: line.out.qty,
      })),
      ...saleTotals(sale),
      currency: 'BDT' as const,
      payment_method: 'COD' as const,
      cod_amount: money(dec(sale.cod_amount)),
      invoice_url: null,
      replayed: true,
    };
  }

  private loadOrder(db: Db, consumerId: number, saleId: number) {
    return db.sale.findFirst({
      where: { id: saleId, consumer_id: consumerId, deleted_at: null },
      include: {
        online_order_meta: true,
        revenue_periods: {
          orderBy: { confirmed_at: 'asc' },
          take: 1,
        },
        items: {
          orderBy: { id: 'asc' },
          select: {
            variant_id: true,
            quantity: true,
            unit_price: true,
            line_total: true,
            promotion_discount_amount: true,
            variant: {
              select: {
                name: true,
                product: {
                  select: {
                    id: true,
                    name: true,
                    web: { select: { slug: true } },
                  },
                },
              },
            },
          },
        },
      },
    });
  }

  /** Lines in the shape of the contract, with the shop's own pictures (a picture of another shop is never selected) */
  private async lines(consumerId: number, items: SavedLine[]) {
    const productIds = [...new Set(items.map((i) => i.variant.product.id))];
    const images = await this.prisma.productWebImage.findMany({
      where: {
        consumer_id: consumerId,
        product_id: { in: productIds },
        media: { consumer_id: consumerId },
      },
      orderBy: [{ position: 'asc' }, { id: 'asc' }],
      include: { media: true },
    });
    return items.map((item) => {
      const own = images.filter(
        (i) => i.product_id === item.variant.product.id,
      );
      const picture =
        own.find((i) => i.variant_id === item.variant_id) ?? own[0];
      const image: StoreImage | null = picture
        ? {
            ...toStoreImage(picture.media, this.config.cloudinaryCloudName),
            alt: picture.alt ?? picture.media.alt,
          }
        : null;
      const lineTotal =
        dec(item.line_total) + dec(item.promotion_discount_amount);
      return {
        slug: item.variant.product.web?.slug ?? '',
        out: {
          variant_id: item.variant_id,
          product_name: item.variant.product.name,
          variant_name: item.variant.name,
          image,
          unit_price: money(dec(item.unit_price)),
          qty: item.quantity,
          line_total: money(lineTotal),
        },
      };
    });
  }

  /** `GET /public/store/orders/track`: the order only for its own phone; every miss is the same 404 */
  async track(host: string, orderInput: string, phoneInput: string) {
    const shop = await this.catalog.liveShop(host);
    const number = orderInput.trim().toUpperCase();
    const international = normalizeBdMobile(phoneInput);
    if (!WEB_NUMBER.test(number) || !international) {
      throw new NotFoundException(ORDER_NOT_FOUND);
    }
    const phone = international.slice(2);
    const found = await this.prisma.sale.findFirst({
      where: {
        consumer_id: shop.consumerId,
        sale_number: number,
        is_online_order: true,
        sale_type: 'sale',
        customer_phone: phone,
        deleted_at: null,
        online_order_meta: { is: { source: 'WEB' } },
      },
      select: { id: true },
    });
    if (!found) throw new NotFoundException(ORDER_NOT_FOUND);
    const sale = await this.loadOrder(this.prisma, shop.consumerId, found.id);
    if (!sale) throw new NotFoundException(ORDER_NOT_FOUND);

    const status = trackStatusOf(sale.online_order_status);
    const lines = await this.lines(shop.consumerId, sale.items);
    const meta = sale.online_order_meta;
    const place = [
      meta?.ship_area
        ? AREA_TEXT[meta.ship_area as keyof typeof AREA_TEXT]
        : null,
      meta?.ship_district,
    ].filter(Boolean);
    const paid = sale.payment_status === 'paid';
    return {
      order_number: sale.sale_number,
      placed_at: sale.created_at.toISOString(),
      status,
      status_label: STATUS_LABELS[status],
      lines: lines.map((line) => {
        const { variant_id: _variant, ...rest } = line.out;
        void _variant;
        return rest;
      }),
      ...saleTotals(sale),
      payment_label: paid
        ? 'Paid'
        : `Cash on delivery: pay ${takaText(dec(sale.total_amount))} when it arrives`,
      address_summary: place.join(', '),
      timeline: timeline(sale, status),
    };
  }
}

/** The timeline the data can prove: placed, first confirmed, delivered; Out for delivery and Cancelled use the last change */
function timeline(
  sale: {
    created_at: Date;
    updated_at: Date;
    delivered_at: Date | null;
    revenue_periods: { confirmed_at: Date }[];
  },
  status: TrackStatus,
) {
  const rows: Array<{ status: TrackStatus; at: Date }> = [
    { status: 'PLACED', at: sale.created_at },
  ];
  const confirmed = sale.revenue_periods[0]?.confirmed_at;
  if (confirmed) rows.push({ status: 'CONFIRMED', at: confirmed });
  if (status === 'OUT_FOR_DELIVERY') {
    rows.push({ status: 'OUT_FOR_DELIVERY', at: sale.updated_at });
  }
  if (status === 'DELIVERED') {
    rows.push({
      status: 'DELIVERED',
      at: sale.delivered_at ?? sale.updated_at,
    });
  }
  if (status === 'CANCELLED') {
    rows.push({ status: 'CANCELLED', at: sale.updated_at });
  }
  return rows.map((row) => ({
    status: row.status,
    label: STATUS_LABELS[row.status],
    at: row.at.toISOString(),
  }));
}

/** subtotal here is the sum of the line totals before the discount, as in a quote */
function saleTotals(sale: {
  items: Array<{
    line_total: Prisma.Decimal;
    promotion_discount_amount: Prisma.Decimal;
  }>;
  discount_amount: Prisma.Decimal;
  shipping_cost: Prisma.Decimal;
  total_amount: Prisma.Decimal;
}) {
  const subtotal = sale.items.reduce(
    (sum, i) => sum + dec(i.line_total) + dec(i.promotion_discount_amount),
    0,
  );
  return {
    subtotal: money(subtotal),
    discount: money(dec(sale.discount_amount)),
    delivery: money(dec(sale.shipping_cost)),
    total: money(dec(sale.total_amount)),
  };
}

function quoteTotals(quote: QuoteResult) {
  return {
    subtotal: money(quote.subtotal),
    discount: money(quote.discount),
    delivery: money(quote.delivery),
    total: money(quote.total),
    currency: 'BDT' as const,
  };
}

/** The first error the quote found, in words for the visitor */
function stockMessage(quote: QuoteResult): string {
  const error = quote.messages.find((m) => m.kind === 'error');
  return error
    ? `${error.text} Please update your cart.`
    : 'Your cart has changed. Please update your cart.';
}

/** A Bangladeshi mobile as staff may have stored it: 01…, 8801… or +8801… */
export function phoneForms(national: string): string[] {
  return [national, `88${national}`, `+88${national}`];
}
