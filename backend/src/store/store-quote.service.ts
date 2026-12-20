import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { CODE_PROBLEM_MESSAGE } from '../campaigns/promo-code';
import { usablePromoCode } from '../campaigns/promo-code-redeem';
import { ConfigService } from '../config/config.service';
import { PromotionsService } from '../consumer/promotions/services/promotions.service';
import { PrismaService } from '../prisma/prisma.service';
import { normalizeBdMobile } from '../sms/sms-phone';
import { toStoreImage } from './store-image';
import {
  LiveShop,
  publishedProduct,
  StoreCatalogService,
  webPrice,
} from './store-catalog.service';
import {
  buildQuote,
  DeliveryArea,
  DeliveryRules,
  mergeCartLines,
  money,
  PromoResult,
  QuoteInputLine,
  QuoteMessage,
  QuoteResult,
  takaText,
  toPoisha,
} from './store-quote';
import { sellableByVariant } from './store-stock';

export const ITEM_GONE = 'One of the items is no longer available.';
export const PROMO_CODE_UNKNOWN = 'That promo code is not valid.';
export const PROMO_CODE_EXPIRED = 'That promo code has expired.';
export const PROMO_CODE_USED_UP = 'That promo code has been used up.';
export const PROMO_CODE_NOT_FOR_CART =
  'That promo code does not apply to this order.';
export const PROMO_CODE_BEATEN = (label: string) =>
  `${label} already gives you a bigger saving than that code.`;

export interface QuoteRequestInput {
  items: Array<{ variant_id: number; qty: number }>;
  area?: DeliveryArea;
  promo_code?: string;
  phone?: string;
}

/**
 * Prices a web cart (docs/online-store/storefront-api.md 4.9). The prices, stock, delivery and promotion all come from
 * the server: the promotion rules are the POS engine itself (`PromotionsService`), asked for the promotions marked
 * "apply automatically"; the best discount wins and one applies per order.
 */
@Injectable()
export class StoreQuoteService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly promotions: PromotionsService,
    private readonly config: ConfigService,
    private readonly catalog: StoreCatalogService,
  ) {}

  /** `POST /public/store/quote`: the cart of a visitor of the signed host, priced by the server */
  async quote(host: string, input: QuoteRequestInput) {
    const shop = await this.catalog.liveShop(host);
    return quoteResponse(await this.price(shop, input));
  }

  /** Prices the cart and returns the working figures (poisha) the order flow needs as well */
  async price(shop: LiveShop, input: QuoteRequestInput): Promise<QuoteResult> {
    const merged = mergeCartLines(input.items);
    const variants = await this.prisma.productVariant.findMany({
      where: {
        id: { in: merged.map((line) => line.variant_id) },
        product: publishedProduct(shop.consumerId),
      },
      select: {
        id: true,
        name: true,
        regular_price: true,
        web_price: { select: { consumer_id: true, price: true } },
        sale_unit: { select: { allow_decimals: true } },
        product: {
          select: {
            id: true,
            name: true,
            tax: true,
            tax_method: true,
            web: { select: { slug: true } },
            web_images: {
              where: {
                consumer_id: shop.consumerId,
                media: { consumer_id: shop.consumerId },
              },
              orderBy: [{ position: 'asc' }, { id: 'asc' }],
              include: { media: true },
            },
          },
        },
      },
    });
    const byId = new Map(variants.map((variant) => [variant.id, variant]));
    if (merged.some((line) => !byId.has(line.variant_id))) {
      throw new BadRequestException(ITEM_GONE);
    }
    const wholeOnly = merged.find(
      (line) =>
        !Number.isInteger(line.qty) &&
        !byId.get(line.variant_id)!.sale_unit.allow_decimals,
    );
    if (wholeOnly) {
      const variant = byId.get(wholeOnly.variant_id)!;
      throw new BadRequestException(
        `${variant.product.name} can only be ordered in whole numbers.`,
      );
    }
    const sellable = await sellableByVariant(
      this.prisma,
      shop.branchId,
      merged.map((line) => line.variant_id),
    );
    const lines: QuoteInputLine[] = merged.map((line) => {
      const variant = byId.get(line.variant_id)!;
      const images = variant.product.web_images;
      const picture =
        images.find((image) => image.variant_id === variant.id) ?? images[0];
      return {
        variantId: variant.id,
        productId: variant.product.id,
        productSlug: variant.product.web!.slug,
        productName: variant.product.name,
        variantName: variant.name,
        image: picture
          ? {
              ...toStoreImage(picture.media, this.config.cloudinaryCloudName),
              alt: picture.alt ?? picture.media.alt,
            }
          : null,
        unitPrice: toPoisha(webPrice(shop.consumerId, variant)),
        taxPercent: variant.product.tax,
        taxMethod: variant.product.tax_method,
        qty: line.qty,
        sellable: sellable.get(variant.id) ?? 0,
        ...(variant.sale_unit.allow_decimals ? { qtyStep: 0.5 } : {}),
      };
    });

    const delivery = await this.deliveryRules(shop.consumerId);
    const area = input.area ?? 'INSIDE_DHAKA';
    const { promo, promoMessages } = await this.promotion(shop, lines, input);
    return buildQuote({ lines, area, delivery, promo, promoMessages });
  }

  private async deliveryRules(consumerId: number): Promise<DeliveryRules> {
    const row = await this.prisma.storeDeliverySetting.findUniqueOrThrow({
      where: { consumer_id: consumerId },
    });
    return {
      insideDhaka: toPoisha(row.inside_dhaka),
      outsideDhaka: toPoisha(row.outside_dhaka),
      freeOver: row.free_over === null ? null : toPoisha(row.free_over),
      freeOverScope: row.free_over_scope,
    };
  }

  /**
   * Asks the POS promotion engine about each automatic promotion that is live for the Online branch and keeps the best
   * discount. A promotion with a minimum purchase the cart does not reach becomes a "Spend X more" message.
   */
  private async promotion(
    shop: LiveShop,
    lines: QuoteInputLine[],
    input: QuoteRequestInput,
  ): Promise<{ promo: PromoResult | null; promoMessages: QuoteMessage[] }> {
    const promoMessages: QuoteMessage[] = [];
    if (lines.some((line) => line.qty > line.sellable)) {
      return { promo: null, promoMessages };
    }
    const customer = await this.customerByPhone(shop.consumerId, input.phone);
    const cart = lines.map((line) => ({
      variant_id: line.variantId,
      quantity: line.qty,
      unit_price: line.unitPrice / 100,
      line_total: (line.unitPrice * line.qty) / 100,
    }));
    const subtotal = lines.reduce(
      (sum, line) => sum + line.unitPrice * line.qty,
      0,
    );
    const active = (
      await this.promotions.findActive(shop.consumerId, shop.branchId)
    ).filter((promotion) => promotion.auto_apply);

    let best: PromoResult | null = null;
    let nudge: { gap: number; name: string } | null = null;
    for (const promotion of active) {
      try {
        const evaluation = await this.promotions.assertAndCalculateDiscount(
          promotion.id,
          shop.consumerId,
          shop.branchId,
          customer?.id,
          cart,
        );
        const discount = toPoisha(evaluation.discount_amount ?? 0);
        if (discount > (best?.discount ?? 0)) {
          best = {
            discount,
            label: promotion.name,
            matchedVariantIds: evaluation.matched_variant_ids ?? [],
            promotionId: promotion.id,
          };
        }
      } catch (error) {
        // Not eligible (400), or removed by staff while we were looking (404): the cart simply has no such offer
        if (error instanceof NotFoundException) continue;
        if (!(error instanceof BadRequestException)) throw error;
        const minPurchase =
          promotion.min_purchase === null
            ? null
            : toPoisha(promotion.min_purchase);
        if (minPurchase === null || subtotal >= minPurchase) continue;
        const gap = minPurchase - subtotal;
        if (
          (!nudge || gap < nudge.gap) &&
          (await this.wouldApply(
            shop,
            promotion.id,
            customer?.id,
            cart,
            gap / 100,
          ))
        ) {
          nudge = { gap, name: promotion.name };
        }
      }
    }
    if (input.promo_code?.trim()) {
      const coded = await this.codedPromotion(shop, input, customer?.id, cart);
      if ('message' in coded) {
        promoMessages.push({ kind: 'warning', text: coded.message });
      } else if (!best || coded.promo.discount >= best.discount) {
        best = coded.promo;
      } else {
        promoMessages.push({
          kind: 'warning',
          text: PROMO_CODE_BEATEN(best.label),
        });
      }
    }
    if (!best && nudge) {
      promoMessages.push({
        kind: 'info',
        text: `Spend ${takaText(nudge.gap)} more to get ${nudge.name}.`,
      });
    }
    return { promo: best, promoMessages };
  }

  /**
   * The promotion a typed promo code stands for, priced for this cart, or the one readable reason it cannot be used. The
   * code must be live for this buyer (phone), and its promotion must apply to the Online branch and the cart. Reasons that
   * would tell a guesser the code exists (another customer's, switched off) are the same "not valid".
   */
  private async codedPromotion(
    shop: LiveShop,
    input: QuoteRequestInput,
    customerId: number | undefined,
    cart: Parameters<PromotionsService['assertAndCalculateDiscount']>[4],
  ): Promise<{ promo: PromoResult } | { message: string }> {
    try {
      const row = await usablePromoCode(
        this.prisma,
        shop.consumerId,
        input.promo_code!,
        {
          customerId,
          phone: input.phone ? normalizeBdMobile(input.phone) : null,
        },
        new Date(),
      );
      const evaluation = await this.promotions.assertAndCalculateDiscount(
        row.promotion_id,
        shop.consumerId,
        shop.branchId,
        customerId,
        cart,
      );
      const discount = toPoisha(evaluation.discount_amount ?? 0);
      if (discount <= 0) return { message: PROMO_CODE_NOT_FOR_CART };
      return {
        promo: {
          discount,
          label: row.promotion.name,
          matchedVariantIds: evaluation.matched_variant_ids ?? [],
          promotionId: row.promotion_id,
          promoCode: row.code,
        },
      };
    } catch (error) {
      if (error instanceof BadRequestException) {
        const text = error.message;
        if (text === CODE_PROBLEM_MESSAGE.expired) {
          return { message: PROMO_CODE_EXPIRED };
        }
        if (text === CODE_PROBLEM_MESSAGE.used_up) {
          return { message: PROMO_CODE_USED_UP };
        }
        const refused = Object.values(CODE_PROBLEM_MESSAGE).includes(text);
        return {
          message: refused ? PROMO_CODE_UNKNOWN : PROMO_CODE_NOT_FOR_CART,
        };
      }
      if (error instanceof NotFoundException) {
        return { message: PROMO_CODE_UNKNOWN };
      }
      throw error;
    }
  }

  /**
   * Whether spending `gap` taka more would really unlock the offer. The engine is asked again with the missing amount as an
   * extra line that matches no product, so an offer that also needs a product the cart lacks is never advertised.
   */
  private async wouldApply(
    shop: LiveShop,
    promotionId: number,
    customerId: number | undefined,
    cart: Parameters<PromotionsService['assertAndCalculateDiscount']>[4],
    gap: number,
  ): Promise<boolean> {
    try {
      await this.promotions.assertAndCalculateDiscount(
        promotionId,
        shop.consumerId,
        shop.branchId,
        customerId,
        [
          ...cart,
          { variant_id: 0, quantity: 1, unit_price: gap, line_total: gap },
        ],
      );
      return true;
    } catch (error) {
      if (
        error instanceof BadRequestException ||
        error instanceof NotFoundException
      ) {
        return false;
      }
      throw error;
    }
  }

  /** The shop's customer with this Bangladeshi mobile, in any of the ways staff may have typed it with the country code */
  private async customerByPhone(consumerId: number, phone?: string) {
    const international = phone ? normalizeBdMobile(phone) : null;
    if (!international) return null;
    const national = international.slice(2);
    return this.prisma.customer.findFirst({
      where: {
        consumer_id: consumerId,
        phone: { in: [national, international, `+${international}`] },
      },
      orderBy: { id: 'asc' },
      select: { id: true },
    });
  }
}

/** The wire shape of a quote (storefront-api.md 4.9) */
export function quoteResponse(quote: QuoteResult) {
  return {
    lines: quote.lines.map((line) => ({
      variant_id: line.variantId,
      product_slug: line.productSlug,
      product_name: line.productName,
      variant_name: line.variantName,
      image: line.image,
      unit_price: money(line.unitPrice),
      qty: line.qty,
      line_total: money(line.lineTotal),
      available: line.available,
      max_qty: line.maxQty,
      ...(line.qtyStep ? { qty_step: line.qtyStep } : {}),
    })),
    subtotal: money(quote.subtotal),
    discount: money(quote.discount),
    discount_label: quote.discountLabel,
    promo_code: quote.promoCode,
    delivery: money(quote.delivery),
    delivery_free: quote.deliveryFree,
    total: money(quote.total),
    currency: 'BDT' as const,
    can_order: quote.canOrder,
    messages: quote.messages,
  };
}
