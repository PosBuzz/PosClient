import {
  desiredStockState,
  moveOnlineOrderStockById,
} from '../online-order-stock';
import {
  Injectable,
  BadRequestException,
  NotFoundException,
  ForbiddenException,
  Logger,
  HttpStatus,
  HttpException,
} from '@nestjs/common';
import { PrismaService } from '../../../prisma/prisma.service';
import {
  availableQuantity,
  collectBatchLocations,
  isBatchExpired,
  notExpiredWhere,
} from '../../inventory/utils/batch-location.util';
import {
  allocateFifo,
  sellableBatchesFifo,
} from '../utils/batch-allocation.util';
import { Prisma } from '@prisma/client';
import { OutboxService } from '../../../outbox/outbox.service';
import { syncOrderRevenue } from '../online-order-revenue';
import {
  countedInPeriod,
  countedNow,
  countedWhenSavedIn,
  everCountedIn,
  isUncounted,
  orderMovement,
  orderTotals,
} from '../revenue-queries';
import { cancelRefundsIn, sumRefunds } from '../cancel-refunds';
import {
  CreateSaleDto,
  PaymentStatus,
  PriceType,
  SaleType,
} from '../dto/create-sale.dto';
import { assertSaleLineMatchesCatalog } from '../utils/sale-pricing.util';
import {
  SaleListFiltersDto,
  SaleRecordStatus,
} from '../dto/sale-list-filters.dto';
import { DeleteSaleDto } from '../dto/delete-sale.dto';
import { UpdateSaleNoteDto } from '../dto/update-sale-note.dto';
import {
  DailyTargetReportDto,
  DailyTargetReportResponse,
  DailyTargetRow,
} from '../dto/daily-target-report.dto';
import {
  EODReportDto,
  EODReportResponse,
  PaymentMethodBreakdown,
  ProductSalesStats,
  EODSummary,
  DeliveryPartnerReportRow,
} from '../dto/eod-report.dto';
import { RewardsService } from '../../../consumer/rewards/services/rewards.service';
import { PromotionsService } from '../../promotions/services/promotions.service';
import { QuotationPdfService } from 'src/consumer/receipt-pdf/services/quotation-pdf.service';
import { errorStack } from '../../../common/utils/error.util';
import { toLocalDateString } from '../../../common/utils/business-time.util';
import { lockDocumentNumbering } from '../../../common/utils/document-number-lock.util';
import {
  reserveAvailableStock,
  takeAvailableStock,
  takeReservedStock,
} from '../../inventory/utils/stock-mutation.util';
import { isClientError } from '../../../common/errors/client-error';
import { UpdateOnlineOrderStatusDto } from '../dto/update-online-order-status.dto';
import {
  redeemPromoCode,
  releasePromoCode,
} from '../../../campaigns/promo-code-redeem';
import { normalizeBdMobile } from '../../../sms/sms-phone';
import { applyOnlineOrderUpdate } from '../../delivery-partners/ledger/order-update';
import { syncPartnerOrder } from '../../delivery-partners/ledger/partner-ledger';
import { unsettledOrderWhere } from '../../delivery-partners/services/delivery-partners.service';
import { UNCONFIRMED_ATTEMPT } from '../../../store/payments/unconfirmed';
import {
  asQty,
  Decimalish,
  variantsRefusingDecimals,
  wholeNumbersOnly,
} from '../../../common/utils/quantity';

/**
 * The batches a sale line took its units from. Lines saved before allocations
 * existed fall back to their single batch.
 */
export function stockLegs(item: {
  batch_id: number | null;
  quantity: Decimalish;
  batch_allocations?: { batch_id: number | null; quantity: Decimalish }[];
}): { batch_id: number; quantity: number }[] {
  const legs = item.batch_allocations?.length
    ? item.batch_allocations
    : [{ batch_id: item.batch_id, quantity: item.quantity }];
  return legs.flatMap((leg) =>
    leg.batch_id
      ? [{ batch_id: leg.batch_id, quantity: asQty(leg.quantity) }]
      : [],
  );
}

/** What the Online Orders screen shows of a web order's details (no consent record, no tracking ids) */
const ONLINE_META_SELECT = {
  source: true,
  payment_method: true,
  ship_address: true,
  ship_area: true,
  ship_district: true,
  ship_note: true,
} as const;

/** Online orders that were not placed on the website; what a person without "View web orders" sees (D-110) */
const WITHOUT_WEB_ORDERS: Prisma.SaleWhereInput = {
  NOT: { online_order_meta: { is: { source: 'WEB' } } },
};
export const WEB_ORDER_MANAGE_DENIED =
  'You need the Manage web orders permission to change an order placed on the website.';

@Injectable()
export class SalesService {
  private readonly logger = new Logger(SalesService.name);
  constructor(
    private prisma: PrismaService,
    private rewardsService: RewardsService,
    _quotationPdfService: QuotationPdfService,
    private promotionsService: PromotionsService,
    private outbox: OutboxService,
  ) {}
  /** Writes `sale.created` in the sale's own transaction, so the invoice message and the sale commit or roll back together */
  private async recordSaleCreated(
    tx: Prisma.TransactionClient,
    sale: {
      id: number;
      consumer_id: number;
      branch_id: number;
      customer_id: number | null;
      is_online_order: boolean;
    },
  ) {
    await this.outbox.record(tx, {
      consumerId: sale.consumer_id,
      type: 'sale.created',
      aggregateId: sale.id,
      payload: {
        sale_id: sale.id,
        branch_id: sale.branch_id,
        customer_id: sale.customer_id,
        is_online_order: sale.is_online_order,
      },
      idempotencyKey: `sale.created:${sale.id}`,
    });
  }

  private async attachAppliedPromotions<T extends { items?: any[] }>(
    sale: T,
    consumerId: number,
  ): Promise<T> {
    if (!sale.items?.length) {
      return sale;
    }

    const appliedPromotionIds = Array.from(
      new Set(
        sale.items
          .map((item) => item.applied_promotion_id)
          .filter(
            (promotionId) => promotionId !== null && promotionId !== undefined,
          )
          .map((promotionId) => Number(promotionId)),
      ),
    );

    if (appliedPromotionIds.length === 0) {
      return sale;
    }

    const promotions = await this.prisma.promotion.findMany({
      where: {
        id: { in: appliedPromotionIds },
        consumer_id: consumerId,
      },
      select: {
        id: true,
        name: true,
        scope: true,
        discount_type: true,
        discount_value: true,
      },
    });

    const promotionMap = new Map(
      promotions.map((promotion) => [promotion.id, promotion]),
    );

    return {
      ...sale,
      items: sale.items.map((item) => ({
        ...item,
        applied_promotion: item.applied_promotion_id
          ? promotionMap.get(Number(item.applied_promotion_id)) || null
          : null,
      })),
    };
  }

  /**
   * Sales rows are never rewritten when a return happens — returns are recorded
   * separately and surfaced alongside the sale. This attaches, per sale:
   *  - return_summary: refund/exchange totals + whether it is fully returned
   *  - items[].returned_quantity
   */
  private async attachReturnSummaries<
    T extends { id: number; items?: any[]; total_amount?: any },
  >(sales: T[]): Promise<T[]> {
    if (!sales.length) return sales;

    const saleIds = sales.map((sale) => sale.id);

    const [returns, returnedByItem] = await Promise.all([
      this.prisma.return.findMany({
        where: { original_sale_id: { in: saleIds } },
        select: {
          id: true,
          return_number: true,
          return_date: true,
          total_refund: true,
          total_exchange: true,
          reason: true,
          original_sale_id: true,
        },
        orderBy: [{ return_date: 'desc' }, { id: 'desc' }],
      }),
      this.prisma.returnItem.groupBy({
        by: ['sale_item_id'],
        where: { return_record: { original_sale_id: { in: saleIds } } },
        _sum: { quantity: true },
      }),
    ]);

    const returnsBySale = new Map<number, typeof returns>();
    for (const returnRecord of returns) {
      const existing = returnsBySale.get(returnRecord.original_sale_id) || [];
      existing.push(returnRecord);
      returnsBySale.set(returnRecord.original_sale_id, existing);
    }

    const returnedQtyByItem = new Map(
      returnedByItem.map((row) => [row.sale_item_id, row._sum.quantity || 0]),
    );

    return sales.map((sale) => {
      const saleReturns = returnsBySale.get(sale.id) || [];

      const items = sale.items?.map((item) => ({
        ...item,
        returned_quantity: returnedQtyByItem.get(item.id) || 0,
      }));

      const totalRefund = saleReturns.reduce(
        (sum, record) => sum + Number(record.total_refund),
        0,
      );
      const totalExchange = saleReturns.reduce(
        (sum, record) => sum + Number(record.total_exchange),
        0,
      );

      const fullyReturned =
        !!items?.length &&
        items.every((item) => item.returned_quantity >= item.quantity);

      return {
        ...sale,
        ...(items ? { items } : {}),
        returns: saleReturns.map(
          ({ original_sale_id: _original_sale_id, ...rest }) => rest,
        ),
        return_summary: {
          has_returns: saleReturns.length > 0,
          return_count: saleReturns.length,
          total_refund: totalRefund,
          total_exchange: totalExchange,
          // Sale total stays untouched; this is what it is worth after refunds
          net_amount: Number(sale.total_amount ?? 0) - totalRefund,
          status: !saleReturns.length
            ? 'none'
            : fullyReturned
              ? 'fully_returned'
              : 'partially_returned',
        },
      };
    });
  }

  async create(
    createSaleDto: CreateSaleDto,
    consumerId: number,
    userId: number,
  ) {
    try {
      if (!createSaleDto.items?.length) {
        throw new BadRequestException('A sale must contain at least one item');
      }

      // Online orders and delivery-later sales each keep their own status and
      // stock hold; a sale that is both would have two statuses that can
      // disagree and a reservation nobody releases. The database enforces the
      // same rule (sales_not_online_and_delivery_later).
      if (createSaleDto.is_online_order && createSaleDto.is_delivery_later) {
        throw new BadRequestException(
          'A sale cannot be both an online order and a delivery-later sale. Choose one.',
        );
      }

      // A shop with an Online branch (the Online Store feature) sells online orders from it and holds their stock until
      // Out for delivery (PLAN 27.9, D-089). A shop without one keeps the old behaviour: stock out at once.
      let holdOnline = false;
      if (
        createSaleDto.is_online_order &&
        createSaleDto.sale_type !== SaleType.QUOTATION
      ) {
        const onlineBranch = await this.prisma.branch.findFirst({
          where: { consumer_id: consumerId, is_online: true },
          select: { id: true, name: true },
        });
        if (onlineBranch) {
          if (createSaleDto.branch_id !== onlineBranch.id) {
            throw new BadRequestException(
              `Online orders are sold from the Online branch (${onlineBranch.name}). Choose that branch.`,
            );
          }
          holdOnline = true;
        }
      }

      // If quotation_id is provided, validate and mark quotation as converted
      if (createSaleDto.quotation_id) {
        const quotation = await this.prisma.sale.findFirst({
          where: {
            id: createSaleDto.quotation_id,
            consumer_id: consumerId,
            sale_type: SaleType.QUOTATION,
          },
        });

        if (!quotation) {
          throw new NotFoundException('Quotation not found');
        }

        if (quotation.converted_to_sale_id) {
          throw new BadRequestException(
            `Quotation has already been converted to sale #${quotation.converted_to_sale_id}`,
          );
        }
      }

      // Validate CREDIT payments before processing
      if (createSaleDto.payments) {
        const creditPayments = createSaleDto.payments.filter(
          (p) => p.payment_method === 'CREDIT',
        );

        if (creditPayments.length > 0 && !createSaleDto.customer_id) {
          throw new BadRequestException(
            'CREDIT payments require a customer account',
          );
        }

        if (creditPayments.length > 0) {
          await this.rewardsService.expireIfDue(consumerId);
        }
        for (const creditPayment of creditPayments) {
          const validation = await this.rewardsService.validateCreditPayment(
            consumerId,
            createSaleDto.customer_id!,
            Number(creditPayment.amount),
          );

          if (!validation.isValid) {
            throw new BadRequestException(
              `Credit payment validation failed: ${validation.reason}`,
            );
          }
        }
      }

      // Validate branch belongs to consumer
      const branch = await this.prisma.branch.findFirst({
        where: { id: createSaleDto.branch_id, consumer_id: consumerId },
      });

      if (!branch) {
        throw new BadRequestException('Branch not found or not accessible');
      }

      // Validate customer if provided
      if (createSaleDto.customer_id) {
        const customer = await this.prisma.customer.findFirst({
          where: { id: createSaleDto.customer_id, consumer_id: consumerId },
        });
        if (!customer) {
          throw new BadRequestException('Customer not found or not accessible');
        }
      }

      // Validate served_by user if provided
      if (createSaleDto.served_by_id) {
        const servedByUser = await this.prisma.user.findFirst({
          where: { id: createSaleDto.served_by_id, consumer_id: consumerId },
        });
        if (!servedByUser) {
          throw new BadRequestException(
            'Served by user not found or not accessible',
          );
        }
      }

      // Decimals (1.5 kg) only for a product whose unit allows them
      const refusedDecimals = await variantsRefusingDecimals(
        this.prisma,
        createSaleDto.items,
      );
      if (refusedDecimals.length) {
        throw new BadRequestException(wholeNumbersOnly(refusedDecimals[0]));
      }

      // Validate items and check stock (skip stock validation for quotations)
      const isQuotation = createSaleDto.sale_type === SaleType.QUOTATION;
      const validationResults = await Promise.all(
        createSaleDto.items.map(async (item) => {
          const variant = await this.prisma.productVariant.findFirst({
            where: {
              id: item.variant_id,
              product: { consumer_id: consumerId },
            },
            include: {
              inventory_items: {
                where: { branch_id: createSaleDto.branch_id },
              },
              product: { select: { tax: true, tax_method: true } },
            },
          });

          if (!variant) {
            throw new BadRequestException(
              `Product variant ${item.variant_id} not found`,
            );
          }

          // Prices and totals come from the client; make sure they are the
          // catalog's and not edited
          assertSaleLineMatchesCatalog(
            item,
            variant,
            createSaleDto.price_type === PriceType.WHOLESALE,
          );

          // Skip stock validation for quotations
          if (isQuotation) {
            return { ...item, selectedBatch: null, allocations: null };
          }

          // Check stock availability for sales
          let availableStock = 0;
          let selectedBatch: any = null;
          let allocations: ReturnType<typeof allocateFifo<any>> = null;

          if (item.batch_id) {
            selectedBatch = variant.inventory_items.find(
              (batch) => batch.id === item.batch_id,
            );
            if (!selectedBatch) {
              throw new BadRequestException(
                `Batch ${item.batch_id} not found for variant ${item.variant_id}`,
              );
            }
            if (isBatchExpired(selectedBatch)) {
              throw new BadRequestException(
                `Batch ${selectedBatch.batch_number} of variant ${item.variant_id} has expired and cannot be sold`,
              );
            }
            availableStock =
              selectedBatch.quantity - selectedBatch.reserved_quantity;
            allocations = [{ batch: selectedBatch, quantity: item.quantity }];
          } else {
            // FIFO: the oldest batches first, skipping expired ones. A line
            // bigger than the oldest batch continues into the next batches.
            const candidates = sellableBatchesFifo(variant.inventory_items);
            const totalFree = candidates.reduce(
              (sum, batch) =>
                sum + asQty(batch.quantity) - asQty(batch.reserved_quantity),
              0,
            );
            allocations = allocateFifo(candidates, item.quantity);
            if (!allocations) {
              throw new BadRequestException(
                `Insufficient stock for variant ${item.variant_id}. Available: ${totalFree}, Requested: ${item.quantity}`,
              );
            }
            selectedBatch = allocations[0].batch;
            availableStock = item.quantity;
          }

          if (availableStock < item.quantity) {
            throw new BadRequestException(
              `Insufficient stock for variant ${item.variant_id}. Available: ${availableStock}, Requested: ${item.quantity}`,
            );
          }

          return { ...item, selectedBatch, allocations };
        }),
      );

      // Calculate totals using frontend-calculated values
      let subtotal = 0;
      let totalTax = 0;

      subtotal = createSaleDto.items.reduce((sum, item) => {
        const itemDiscounts =
          (Number(item.average_discount_amount) || 0) +
          (Number(item.special_discount_amount) || 0) +
          (Number(item.promotion_discount_amount) || 0);
        const originalBase = Number(item.line_total) + itemDiscounts;
        return sum + (originalBase - Number(item.tax_amount || 0));
      }, 0);

      totalTax = createSaleDto.items.reduce(
        (sum, item) => sum + (Number(item.tax_amount) || 0),
        0,
      );

      const averageDiscountAmount = createSaleDto.items.reduce(
        (sum, item) => sum + (Number(item.average_discount_amount) || 0),
        0,
      );
      const specialDiscountAmount = createSaleDto.items.reduce(
        (sum, item) => sum + (Number(item.special_discount_amount) || 0),
        0,
      );
      const itemPromotionDiscountAmount = createSaleDto.items.reduce(
        (sum, item) => sum + (Number(item.promotion_discount_amount) || 0),
        0,
      );

      // Each promotion's discount spread over the lines may not exceed what the
      // server itself calculates for that promotion on this cart
      await this.assertItemPromotionDiscounts(createSaleDto, consumerId);

      let promotionDiscountAmount = 0;
      let promotionId: number | null = null;

      if (createSaleDto.applied_promotion_id) {
        const promotionEvaluation =
          await this.promotionsService.assertAndCalculateDiscount(
            createSaleDto.applied_promotion_id,
            consumerId,
            createSaleDto.branch_id,
            createSaleDto.customer_id,
            createSaleDto.items.map((item) => ({
              variant_id: item.variant_id,
              quantity: item.quantity,
              unit_price: item.unit_price,
              line_total: item.line_total,
            })),
          );

        promotionDiscountAmount =
          itemPromotionDiscountAmount ||
          Number(promotionEvaluation.discount_amount) ||
          0;
        promotionId = createSaleDto.applied_promotion_id;
      }

      if (!createSaleDto.applied_promotion_id) {
        promotionDiscountAmount = itemPromotionDiscountAmount;
      }

      const totalDiscountAmount =
        averageDiscountAmount + specialDiscountAmount + promotionDiscountAmount;
      const shippingCost = Number(createSaleDto.shipping_cost) || 0;

      // Round to cents like the stored Decimal(10,2) and the POS display; the
      // unrounded float sum made fully paid sales compare as partially paid.
      const totalAmount = Number(
        (subtotal - totalDiscountAmount + totalTax + shippingCost).toFixed(2),
      );

      // Calculate payment totals and determine payment status
      let totalPaymentAmount = 0;

      if (createSaleDto.payments && createSaleDto.payments.length > 0) {
        totalPaymentAmount = createSaleDto.payments.reduce(
          (sum, payment) => sum + payment.amount,
          0,
        );
      } else {
        totalPaymentAmount = 0;
      }

      // Determine payment status — "nothing paid" must be checked first, else a
      // fully unpaid sale falls into the PARTIAL branch and DUE is unreachable
      let paymentStatus = PaymentStatus.PAID;
      if (totalPaymentAmount === 0) {
        paymentStatus = PaymentStatus.DUE;
      } else if (totalPaymentAmount < totalAmount) {
        paymentStatus = PaymentStatus.PARTIAL;
      }

      // Create sale with items in transaction
      const result = await this.prisma.$transaction(async (tx) => {
        // Number generation happens under a per-tenant lock so concurrent
        // sales cannot read the same latest number
        await lockDocumentNumbering(tx, 'sale', consumerId);
        const saleNumber =
          createSaleDto.sale_type === SaleType.QUOTATION
            ? await this.generateQuotationNumber(consumerId, tx)
            : await this.generateSaleNumber(consumerId, tx);

        // Create sale
        const sale = await tx.sale.create({
          data: {
            sale_number: saleNumber,
            consumer_id: consumerId,
            customer_id: createSaleDto.customer_id,
            customer_name: createSaleDto.customer_name,
            customer_phone: createSaleDto.customer_phone,
            customer_email: createSaleDto.customer_email,
            promotion_id: promotionId,
            branch_id: createSaleDto.branch_id,
            user_id: userId,
            served_by_id: createSaleDto.served_by_id ?? null,
            sale_type: createSaleDto.sale_type || SaleType.SALE,
            price_type: createSaleDto.price_type || 'regular',
            subtotal,
            discount_amount: totalDiscountAmount,
            promotion_discount: promotionDiscountAmount,
            shipping_cost: shippingCost,
            tax_amount: totalTax,
            total_amount: totalAmount,
            payment_status: paymentStatus,
            received_amount: totalPaymentAmount,
            notes: createSaleDto.notes,
            is_online_order: createSaleDto.is_online_order || false,
            online_order_status: createSaleDto.is_online_order
              ? createSaleDto.online_order_status || 'PENDING'
              : null,
            is_delivery_later: createSaleDto.is_delivery_later || false,
            delivery_status: createSaleDto.is_delivery_later ? 'PENDING' : null,
            ...(holdOnline
              ? { stock_mode: 'HOLD_THEN_DEDUCT', stock_state: 'HELD' }
              : {}),
          },
        });

        // If converting from quotation, mark the quotation as converted
        if (createSaleDto.quotation_id) {
          // Conditional so two concurrent conversions cannot both succeed
          const marked = await tx.sale.updateMany({
            where: {
              id: createSaleDto.quotation_id,
              converted_to_sale_id: null,
            },
            data: {
              converted_to_sale_id: sale.id,
              converted_at: new Date(),
            },
          });
          if (marked.count !== 1) {
            throw new BadRequestException(
              'Quotation has already been converted to a sale',
            );
          }
        }

        // Create sale payments if using new system
        if (createSaleDto.payments && createSaleDto.payments.length > 0) {
          await Promise.all(
            createSaleDto.payments.map(async (payment) => {
              return tx.salePayment.create({
                data: {
                  sale_id: sale.id,
                  payment_method: payment.payment_method,
                  payment_type: payment.payment_type,
                  amount: payment.amount,
                  reference: payment.reference,
                },
              });
            }),
          );
        }

        // Redeem CREDIT (reward points) in the same transaction, so a sale is
        // never recorded as paid by points the customer was not charged
        if (createSaleDto.customer_id && createSaleDto.payments) {
          const creditTotal = createSaleDto.payments
            .filter((payment) => payment.payment_method === 'CREDIT')
            .reduce((sum, payment) => sum + Number(payment.amount), 0);
          if (creditTotal > 0) {
            const rewardSettings =
              await this.rewardsService.getSettings(consumerId);
            // With partial redemption off, points must pay the whole sale
            if (
              !rewardSettings.allow_partial_redemption &&
              Math.round(creditTotal * 100) <
                Math.round(Number(sale.total_amount) * 100)
            ) {
              throw new BadRequestException(
                'Partial redemption is turned off: reward points must cover the whole sale',
              );
            }
          }
          for (const payment of createSaleDto.payments) {
            if (payment.payment_method !== 'CREDIT') continue;
            await this.rewardsService.processCreditPayment(
              consumerId,
              createSaleDto.customer_id,
              Number(payment.amount),
              sale.id,
              payment.reference,
              tx,
            );
          }
        }

        // Create sale items and update inventory with audit logs. Sequential so
        // a failed stock check aborts the transaction before later writes run.
        for (const item of validationResults) {
          // One stored line per product, however many batches it is taken from
          const saleItem = await tx.saleItem.create({
            data: {
              sale_id: sale.id,
              variant_id: item.variant_id,
              batch_id: item.selectedBatch?.id || null,
              quantity: item.quantity,
              unit_price: item.unit_price,
              sold_unit_price: item.sold_unit_price ?? null,
              average_discount_amount: item.average_discount_amount || 0,
              special_discount_amount: item.special_discount_amount || 0,
              promotion_discount_amount: item.promotion_discount_amount || 0,
              applied_promotion_id: item.applied_promotion_id || null,
              tax_amount: item.tax_amount || 0,
              line_total: item.line_total,
            },
          });

          // Only update inventory for actual sales, not quotations
          if (isQuotation || !item.allocations) continue;

          for (const { batch, quantity } of item.allocations) {
            await tx.saleItemBatch.create({
              data: {
                sale_item_id: saleItem.id,
                batch_id: batch.id,
                quantity,
              },
            });

            // Atomic check-and-update: the availability check above ran
            // outside this transaction, so a concurrent sale may have taken
            // the stock since then
            const updatedBatch =
              createSaleDto.is_delivery_later || holdOnline
                ? await reserveAvailableStock(tx, batch.id, quantity)
                : await takeAvailableStock(tx, batch.id, quantity);

            if (!updatedBatch) {
              throw new BadRequestException(
                `Insufficient stock for variant ${item.variant_id}. Stock changed while the sale was being saved; please try again.`,
              );
            }

            if (!createSaleDto.is_delivery_later && !holdOnline) {
              await tx.inventoryAuditLog.create({
                data: {
                  consumer_id: consumerId,
                  branch_id: createSaleDto.branch_id,
                  variant_id: item.variant_id,
                  batch_id: batch.id,
                  inventoryBatchId: batch.id,
                  event_type: 'SALE_OUT',
                  quantity_delta: -quantity,
                  quantity_after: updatedBatch.quantity,
                  reference_id: saleItem.id,
                  reference_type: 'sale_items',
                  notes: `Sale #${saleNumber} - Qty: ${quantity}`,
                  created_by_user_id: userId,
                },
              });
            }
          }
        }

        // Staff may place the order already past Pending; the stock goes where that status says
        if (holdOnline) {
          const target = desiredStockState(sale.online_order_status, null);
          if (target !== 'HELD') {
            await moveOnlineOrderStockById(tx, sale.id, target, userId, {
              reason: 'order placed with this status',
            });
          }
        }

        // A promo code the customer gave: its use is counted in this transaction, so a refused code refuses the sale
        if (createSaleDto.promo_code?.trim()) {
          await redeemPromoCode(
            tx,
            {
              consumerId,
              code: createSaleDto.promo_code,
              saleId: sale.id,
              promotionId,
              customerId: createSaleDto.customer_id ?? null,
              phone: normalizeBdMobile(createSaleDto.customer_phone ?? ''),
              discount: promotionDiscountAmount,
            },
            sale.sale_date,
          );
        }

        // An online order of the Online Store counts, earns points and is announced only once confirmed (D-091);
        // staff may create it already confirmed, which counts from its sale date
        if (holdOnline) {
          await syncOrderRevenue(tx, sale.id, {
            userId,
            outbox: this.outbox,
            now: sale.sale_date,
          });
        } else if (sale.sale_type === SaleType.SALE) {
          await this.recordSaleCreated(tx, sale);
        }

        return sale;
      });

      if (promotionId) {
        await this.promotionsService.closePromotionIfExhausted(
          promotionId,
          consumerId,
        );
      }

      // Award rewards points if sale is completed and customer is provided. Online orders of the Online Store earn
      // theirs when confirmed, inside the same transaction as the status (D-091)
      if (
        !holdOnline &&
        result.customer_id &&
        result.sale_type === 'sale' &&
        (result.payment_status === 'paid' ||
          result.payment_status === 'partial')
      ) {
        try {
          const rewardSettings =
            await this.rewardsService.getSettings(consumerId);
          // "Earn points on sales only" earns on fully paid sales. With it off,
          // a part-paid sale also earns, on the amount already received.
          const earnsOnThisSale =
            result.payment_status === 'paid' ||
            !rewardSettings.earn_on_sale_only;
          const creditPaymentAmount =
            createSaleDto.payments
              ?.filter((payment) => payment.payment_method === 'CREDIT')
              .reduce((sum, payment) => sum + Number(payment.amount), 0) || 0;

          const earningBase =
            result.payment_status === 'paid'
              ? Number(result.total_amount)
              : Number(result.received_amount);
          const rewardEligibleAmount = earningBase - creditPaymentAmount;

          if (earnsOnThisSale && rewardEligibleAmount > 0) {
            await this.rewardsService.earnPoints(
              consumerId,
              result.customer_id,
              result.id,
              rewardEligibleAmount,
            );
          }
        } catch (error) {
          console.error('Failed to award rewards points:', error);
        }
      }

      // Return created sale/quotation with full details
      if (isQuotation) {
        return await this.findOneQuotation(result.id, consumerId);
      } else {
        return await this.findOne(result.id, consumerId);
      }
    } catch (error) {
      if (isClientError(error)) {
        throw error;
      }

      this.logger.error(
        `Error creating sale for consumer ${consumerId} and user ${userId}`,
        errorStack(error),
      );
      throw new HttpException(
        'Failed to create sale',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  async findAll(filters: SaleListFiltersDto, consumerId: number) {
    const {
      page = 1,
      limit = 20,
      search,
      branch_id,
      payment_method,
      payment_status,
      date_from,
      date_to,
      sort_by = 'created_at',
      sort_order = 'desc',
      source,
      status = SaleRecordStatus.ACTIVE,
    } = filters;

    try {
      const skip = (page - 1) * limit;

      const where: any = {
        consumer_id: consumerId,
        sale_type: SaleType.SALE, // Only return actual sales, not quotations
        deleted_at: status === SaleRecordStatus.DELETED ? { not: null } : null,
      };

      if (search) {
        where.OR = [
          { sale_number: { contains: search, mode: 'insensitive' } },
          { customer_name: { contains: search, mode: 'insensitive' } },
          { customer_phone: { contains: search, mode: 'insensitive' } },
          { customer_email: { contains: search, mode: 'insensitive' } },
        ];
      }

      if (branch_id) {
        where.branch_id = branch_id;
      }

      if (payment_method) {
        // For new multi-payment system, search in SalePayment table
        where.payments = {
          some: {
            payment_method: payment_method,
          },
        };
      }

      if (payment_status) {
        where.payment_status = payment_status;
      }

      if (date_from || date_to) {
        where.sale_date = {};
        if (date_from) {
          where.sale_date.gte = new Date(date_from);
        }
        if (date_to) {
          where.sale_date.lte = new Date(date_to);
        }
      }

      // Filter sales by source (quotation or direct)
      if (source === 'quotation') {
        // Show only sales that were converted from quotations
        where.converted_from_quotations = {
          some: {},
        };
      } else if (source === 'direct') {
        // Show only sales that were NOT converted from quotations
        where.converted_from_quotations = {
          none: {},
        };
      }

      const [sales, total] = await Promise.all([
        this.prisma.sale.findMany({
          where,
          skip,
          take: limit,
          orderBy: [{ [sort_by]: sort_order }, { id: sort_order }],
          include: {
            customer: true,
            branch: true,
            user: { select: { id: true, name: true } },
            served_by: { select: { id: true, name: true } },
            deleted_by: { select: { id: true, name: true } },
            payments: true, // Include payment details
            items: {
              include: {
                variant: {
                  include: {
                    product: true,
                    sale_unit: true,
                  },
                },
                batch: true,
              },
            },
          },
        }),
        this.prisma.sale.count({ where }),
      ]);

      const totalPages = Math.ceil(total / limit);

      // Calculate summary stats
      const summary = await this.calculateSummaryStats(where);

      const result = {
        data: sales,
        meta: {
          total,
          page,
          limit,
          total_pages: totalPages,
        },
        summary,
      };

      const salesWithPromotions = await Promise.all(
        sales.map((sale) => this.attachAppliedPromotions(sale, consumerId)),
      );

      return {
        ...result,
        data: await this.attachReturnSummaries(salesWithPromotions),
      };
    } catch (error) {
      if (isClientError(error)) {
        throw error;
      }
      this.logger.error(
        `Error fetching sales for consumer ${consumerId} with filters`,
        errorStack(error),
      );
      throw new HttpException(
        'Failed to fetch sales',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  async findOne(id: number, consumerId: number, includeDeleted = false) {
    try {
      const sale = await this.prisma.sale.findFirst({
        where: {
          id,
          consumer_id: consumerId,
          sale_type: SaleType.SALE, // Only return actual sales, not quotations
          ...(includeDeleted ? {} : { deleted_at: null }),
        },
        include: {
          customer: {
            include: {
              rewards_points: true,
            },
          },
          consumer: true, // Include consumer data directly
          branch: true,
          user: { select: { id: true, name: true } },
          served_by: { select: { id: true, name: true } },
          deleted_by: { select: { id: true, name: true } },
          promotion: {
            select: {
              id: true,
              name: true,
              scope: true,
              discount_type: true,
              discount_value: true,
            },
          },
          payments: true, // Include payment details
          converted_from_quotations: {
            // Include original quotations if converted
            select: {
              id: true,
              sale_number: true,
              created_at: true,
            },
          },
          items: {
            include: {
              variant: {
                include: {
                  product: true,
                  sale_unit: true,
                },
              },
              batch: true,
            },
          },
        },
      });

      if (!sale) {
        throw new NotFoundException('Sale not found');
      }

      const withPromotions = await this.attachAppliedPromotions(
        sale,
        consumerId,
      );
      const [withReturns] = await this.attachReturnSummaries([withPromotions]);

      return withReturns;
    } catch (error) {
      if (isClientError(error)) {
        throw error;
      }

      this.logger.error(
        `Error fetching sale ${id} for consumer ${consumerId}`,
        errorStack(error),
      );
      throw new HttpException(
        'Failed to fetch sale',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  /**
   * Notes are the only editable field on a completed sale — nothing financial
   * can be rewritten after the fact.
   */
  async updateNote(
    id: number,
    consumerId: number,
    dto: UpdateSaleNoteDto,
    userId: number,
  ) {
    const sale = await this.prisma.sale.findFirst({
      where: { id, consumer_id: consumerId, deleted_at: null },
      select: { id: true, sale_number: true },
    });

    if (!sale) {
      throw new NotFoundException('Sale not found');
    }

    try {
      await this.prisma.sale.update({
        where: { id: sale.id },
        data: { notes: dto.notes?.trim() ? dto.notes.trim() : null },
      });

      this.logger.log(
        `Note updated on sale ${sale.sale_number} by user ${userId}`,
      );

      return await this.findOne(id, consumerId);
    } catch (error) {
      if (isClientError(error)) {
        throw error;
      }
      this.logger.error(
        `Error updating note on sale ${id} for consumer ${consumerId}`,
        errorStack(error),
      );
      throw new HttpException(
        'Failed to update sale note',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  /**
   * Points earned by a sale are cancelled with an offsetting ADJUSTMENT when the
   * sale is deleted, and re-applied when it is restored. Never destructive: the
   * original EARN transaction stays in the customer's history.
   */
  private async reverseSaleRewardPoints(
    saleId: number,
    consumerId: number,
    userId: number,
    context: { saleNumber: string; direction: 'delete' | 'restore' },
  ) {
    try {
      const transactions = await this.prisma.rewardsPointTransaction.findMany({
        where: {
          sale_id: saleId,
          consumer_id: consumerId,
          type: { in: ['EARN', 'ADJUSTMENT'] },
        },
        select: { customer_id: true, points: true },
      });

      const netByCustomer = new Map<number, number>();
      for (const transaction of transactions) {
        netByCustomer.set(
          transaction.customer_id,
          (netByCustomer.get(transaction.customer_id) || 0) +
            transaction.points,
        );
      }

      for (const [customerId, netPoints] of netByCustomer) {
        // On delete we cancel the points the sale earned, on restore we re-add them
        const points = context.direction === 'delete' ? -netPoints : netPoints;
        if (!points) continue;

        await this.rewardsService.adjustPoints(
          consumerId,
          {
            customer_id: customerId,
            points,
            description:
              context.direction === 'delete'
                ? `Points reversed - sale #${context.saleNumber} deleted`
                : `Points re-applied - sale #${context.saleNumber} restored`,
          },
          userId,
        );
      }
    } catch (error) {
      // Never block the delete/restore itself on a rewards bookkeeping failure
      this.logger.error(
        `Failed to ${context.direction} rewards points for sale ${saleId}`,
        errorStack(error),
      );
    }
  }

  /**
   * Soft-deletes a sale: the row is kept (and stays visible in the Deleted tab)
   * but is excluded from every listing, report and stat. Stock sold by the sale
   * is put back into the exact batches it came from.
   *
   * Refused when the sale already has a return, or has payments collected after
   * the sale was created (partial payments) — those must be unwound first.
   */
  async softDelete(
    id: number,
    consumerId: number,
    userId: number,
    dto: DeleteSaleDto,
  ) {
    const sale = await this.prisma.sale.findFirst({
      where: {
        id,
        consumer_id: consumerId,
        sale_type: SaleType.SALE,
        deleted_at: null,
      },
      include: {
        items: { include: { batch_allocations: true } },
        payments: true,
        returns_as_original: { select: { id: true, return_number: true } },
        returns_as_exchange: { select: { id: true } },
      },
    });

    if (!sale) {
      throw new NotFoundException('Sale not found');
    }

    if (sale.returns_as_original.length) {
      throw new BadRequestException(
        `This sale has ${sale.returns_as_original.length} return(s) against it (${sale.returns_as_original
          .map((record) => record.return_number)
          .join(', ')}). Delete or reverse the return(s) first.`,
      );
    }

    if (sale.returns_as_exchange.length) {
      throw new BadRequestException(
        'This sale was created as an exchange for a return and cannot be deleted.',
      );
    }

    // Payments recorded after the sale was created = partial payment collections
    const laterPayments = sale.payments.filter(
      (payment) =>
        payment.created_at.getTime() - sale.created_at.getTime() > 60_000,
    );
    if (laterPayments.length) {
      throw new BadRequestException(
        'This sale has partial payments collected after it was created. Reverse those payments before deleting.',
      );
    }

    if (sale.converted_to_sale_id) {
      throw new BadRequestException(
        'A quotation-converted record cannot be deleted from here.',
      );
    }

    if (sale.partner_settlement_id) {
      throw new BadRequestException(
        `This order is settled with its delivery partner in payout #${sale.partner_settlement_id}. Void that payout first.`,
      );
    }

    try {
      await this.prisma.$transaction(async (tx) => {
        // Claim the delete first: a concurrent delete of the same sale must not
        // restock twice
        const claimed = await tx.sale.updateMany({
          where: { id: sale.id, deleted_at: null },
          data: {
            deleted_at: new Date(),
            deleted_by_id: userId,
            delete_reason: dto?.reason?.trim() || null,
          },
        });
        if (claimed.count !== 1) {
          throw new BadRequestException('Sale has already been deleted');
        }
        // A deleted online order no longer counts in its delivery partner's balance
        if (sale.is_online_order) await syncPartnerOrder(tx, sale.id, userId);
        // A promo code the sale used becomes usable again
        await releasePromoCode(tx, sale.id);

        const isPendingDelivery =
          sale.is_delivery_later && sale.delivery_status === 'PENDING';
        const isCancelledDelivery =
          sale.is_delivery_later && sale.delivery_status === 'CANCELLED';

        // A held online order gives its stock back wherever it is (hold released, or units that went out restocked)
        const heldOnline = sale.stock_mode === 'HOLD_THEN_DEDUCT';
        if (heldOnline) {
          await moveOnlineOrderStockById(tx, sale.id, 'NONE', userId, {
            restockEvent: 'SALE_DELETE_IN',
            reason: 'order deleted',
          });
        }

        for (const item of sale.items) {
          if (isCancelledDelivery || heldOnline) continue;

          for (const leg of stockLegs(item)) {
            const updatedBatch = await tx.inventoryBatch.update({
              where: { id: leg.batch_id },
              data: isPendingDelivery
                ? { reserved_quantity: { decrement: leg.quantity } }
                : { quantity: { increment: leg.quantity } },
            });

            if (isPendingDelivery) continue;

            await tx.inventoryAuditLog.create({
              data: {
                consumer_id: consumerId,
                branch_id: sale.branch_id,
                variant_id: item.variant_id,
                batch_id: leg.batch_id,
                inventoryBatchId: leg.batch_id,
                event_type: 'SALE_DELETE_IN',
                quantity_delta: leg.quantity,
                quantity_after: updatedBatch.quantity,
                reference_id: item.id,
                reference_type: 'sale_items',
                notes: `Sale #${sale.sale_number} deleted - stock restored: ${leg.quantity}`,
                created_by_user_id: userId,
              },
            });
          }
        }
      });

      // Reverse any rewards points the sale earned, as an auditable adjustment
      await this.reverseSaleRewardPoints(sale.id, consumerId, userId, {
        saleNumber: sale.sale_number,
        direction: 'delete',
      });

      this.logger.log(
        `Sale ${sale.sale_number} soft-deleted by user ${userId}`,
      );

      return {
        message: 'Sale deleted and stock restored',
        sale_id: sale.id,
      };
    } catch (error) {
      if (isClientError(error)) {
        throw error;
      }
      this.logger.error(
        `Error deleting sale ${id} for consumer ${consumerId}`,
        errorStack(error),
      );
      throw new HttpException(
        'Failed to delete sale',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  /**
   * Restores a soft-deleted sale, taking the stock back out of the same batches.
   * Refused when a batch no longer holds enough stock to cover the sale.
   */
  async restore(id: number, consumerId: number, userId: number) {
    const sale = await this.prisma.sale.findFirst({
      where: {
        id,
        consumer_id: consumerId,
        sale_type: SaleType.SALE,
        deleted_at: { not: null },
      },
      include: { items: { include: { batch_allocations: true } } },
    });

    if (!sale) {
      throw new NotFoundException('Deleted sale not found');
    }

    const requiredByBatch = new Map<number, number>();
    for (const item of sale.items) {
      for (const leg of stockLegs(item)) {
        requiredByBatch.set(
          leg.batch_id,
          (requiredByBatch.get(leg.batch_id) || 0) + leg.quantity,
        );
      }
    }

    const isPendingDelivery =
      sale.is_delivery_later && sale.delivery_status === 'PENDING';
    const isCancelledDelivery =
      sale.is_delivery_later && sale.delivery_status === 'CANCELLED';

    const batches = await this.prisma.inventoryBatch.findMany({
      where: { id: { in: [...requiredByBatch.keys()] } },
      select: {
        id: true,
        quantity: true,
        reserved_quantity: true,
        batch_number: true,
      },
    });

    // A held online order is checked by the conditional stock moves inside the transaction
    const heldOnline = sale.stock_mode === 'HOLD_THEN_DEDUCT';
    const missing =
      isCancelledDelivery || heldOnline
        ? []
        : batches.filter((batch) => {
            const required = requiredByBatch.get(batch.id) || 0;
            return isPendingDelivery
              ? asQty(batch.quantity) - asQty(batch.reserved_quantity) <
                  required
              : asQty(batch.quantity) < required;
          });

    if (missing.length || batches.length !== requiredByBatch.size) {
      throw new BadRequestException(
        'Cannot restore this sale: the stock it consumed is no longer available in the original batch(es).',
      );
    }

    try {
      await this.prisma.$transaction(async (tx) => {
        // Claim the restore first: a concurrent restore must not deduct twice
        const claimed = await tx.sale.updateMany({
          where: { id: sale.id, deleted_at: { not: null } },
          data: {
            deleted_at: null,
            deleted_by_id: null,
            delete_reason: null,
          },
        });
        if (claimed.count !== 1) {
          throw new BadRequestException('Sale has already been restored');
        }
        if (sale.is_online_order) await syncPartnerOrder(tx, sale.id, userId);

        if (heldOnline) {
          // Back to where its status says: held, out or nothing (a cancelled order stays cancelled)
          await moveOnlineOrderStockById(
            tx,
            sale.id,
            desiredStockState(sale.online_order_status, sale.hold_expired_at),
            userId,
            {
              takeEvent: 'SALE_RESTORE_OUT',
              reason: 'order restored',
              shortMessage:
                'Cannot restore this sale: the stock it consumed is no longer available in the original batch(es).',
            },
          );
        }

        for (const item of sale.items) {
          if (isCancelledDelivery || heldOnline) continue;

          for (const leg of stockLegs(item)) {
            // Atomic check-and-update; the availability check above ran
            // outside this transaction
            const updatedBatch = isPendingDelivery
              ? await reserveAvailableStock(tx, leg.batch_id, leg.quantity)
              : await takeAvailableStock(tx, leg.batch_id, leg.quantity);
            if (!updatedBatch) {
              throw new BadRequestException(
                'Cannot restore this sale: the stock it consumed is no longer available in the original batch(es).',
              );
            }

            if (isPendingDelivery) continue;

            await tx.inventoryAuditLog.create({
              data: {
                consumer_id: consumerId,
                branch_id: sale.branch_id,
                variant_id: item.variant_id,
                batch_id: leg.batch_id,
                inventoryBatchId: leg.batch_id,
                event_type: 'SALE_RESTORE_OUT',
                quantity_delta: -leg.quantity,
                quantity_after: updatedBatch.quantity,
                reference_id: item.id,
                reference_type: 'sale_items',
                notes: `Sale #${sale.sale_number} restored - stock deducted: ${leg.quantity}`,
                created_by_user_id: userId,
              },
            });
          }
        }
      });

      await this.reverseSaleRewardPoints(sale.id, consumerId, userId, {
        saleNumber: sale.sale_number,
        direction: 'restore',
      });

      this.logger.log(`Sale ${sale.sale_number} restored by user ${userId}`);

      return await this.findOne(id, consumerId);
    } catch (error) {
      if (isClientError(error)) {
        throw error;
      }
      this.logger.error(
        `Error restoring sale ${id} for consumer ${consumerId}`,
        errorStack(error),
      );
      throw new HttpException(
        'Failed to restore sale',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  async findBySaleNumber(saleNumber: string, consumerId: number) {
    try {
      const sale = await this.prisma.sale.findFirst({
        where: {
          sale_number: saleNumber,
          consumer_id: consumerId,
          sale_type: SaleType.SALE, // Only return actual sales, not quotations
          deleted_at: null, // Deleted sales cannot be returned against
        },
        include: {
          customer: {
            include: {
              rewards_points: true,
            },
          },
          branch: true,
          user: { select: { id: true, name: true } },
          served_by: { select: { id: true, name: true } },
          promotion: {
            select: {
              id: true,
              name: true,
              scope: true,
              discount_type: true,
              discount_value: true,
            },
          },
          payments: true,
          items: {
            include: {
              variant: {
                include: {
                  product: true,
                  sale_unit: true,
                },
              },
              batch: true,
            },
          },
        },
      });

      if (!sale) {
        throw new NotFoundException('Sale not found with that sale number');
      }

      // Calculate available_for_return for each item by checking existing returns
      const saleWithAvailableQuantities = {
        ...sale,
        items: await Promise.all(
          sale.items.map(async (item) => {
            // Get total quantity already returned for this sale item
            const returnedQuantity = await this.prisma.returnItem.aggregate({
              where: {
                sale_item_id: item.id,
              },
              _sum: {
                quantity: true,
              },
            });

            const totalReturned = returnedQuantity._sum?.quantity || 0;
            const availableForReturn =
              asQty(item.quantity) - asQty(totalReturned);

            return {
              ...item,
              available_for_return: Math.max(0, availableForReturn), // Ensure it's never negative
            };
          }),
        ),
      };

      // Calculate return summary for this sale
      const returns = await this.prisma.return.findMany({
        where: {
          original_sale_id: sale.id,
        },
        include: {
          payments: true,
          exchanges: true,
          items: true,
        },
      });

      // Calculate totals from all returns
      const totalRefunded = returns.reduce(
        (sum, ret) => sum + parseFloat(ret.total_refund.toString()),
        0,
      );
      const totalExchanged = returns.reduce(
        (sum, ret) => sum + parseFloat(ret.total_exchange.toString()),
        0,
      );
      // Returned value that cancelled the customer's due instead of being paid out
      const totalDueCancelled = returns.reduce(
        (sum, ret) => sum + Number(ret.due_reduction ?? 0),
        0,
      );
      const totalAlreadyReturned =
        totalRefunded + totalExchanged + totalDueCancelled;
      // Each cancelled due lowered the sale total, so add it back
      const availableAmount =
        parseFloat(sale.total_amount.toString()) +
        totalDueCancelled -
        totalAlreadyReturned;
      const dueAmount = Math.max(
        0,
        Number(sale.total_amount) - Number(sale.received_amount),
      );

      const saleItemMap = new Map(sale.items.map((item) => [item.id, item]));
      const totalItemValueAlreadyReturned = returns.reduce((sum, ret) => {
        const returnItemsValue = ret.items.reduce((itemSum, returnedItem) => {
          const originalItem = saleItemMap.get(returnedItem.sale_item_id);
          if (!originalItem) return itemSum;

          const originalQty = Number(originalItem.quantity) || 0;
          const ratio =
            originalQty > 0 ? Number(returnedItem.quantity) / originalQty : 0;
          return itemSum + (Number(originalItem.line_total) || 0) * ratio;
        }, 0);

        return sum + returnItemsValue;
      }, 0);

      const shippingRefunded = Math.max(
        0,
        totalAlreadyReturned - totalItemValueAlreadyReturned,
      );
      const availableShippingRefund = Math.max(
        0,
        Number(sale.shipping_cost || 0) - shippingRefunded,
      );

      const returnSummary = {
        total_returned: returns.length,
        total_refunded: totalRefunded,
        total_exchanged: totalExchanged,
        total_already_returned: totalAlreadyReturned,
        total_due_cancelled: totalDueCancelled,
        // Still owed on the sale; a return cancels this first and pays out only the rest
        due_amount: dueAmount,
        available_amount: Math.max(0, availableAmount), // Ensure it's never negative
        shipping_refunded: shippingRefunded,
        available_shipping_refund: availableShippingRefund,
        returns: returns.map((ret) => ({
          id: ret.id,
          return_number: ret.return_number,
          return_date: ret.return_date,
          total_refund: parseFloat(ret.total_refund.toString()),
          total_exchange: parseFloat(ret.total_exchange.toString()),
          reason: ret.reason,
        })),
      };

      const saleWithReturnSummary = {
        ...saleWithAvailableQuantities,
        return_summary: returnSummary,
      };

      return await this.attachAppliedPromotions(
        saleWithReturnSummary,
        consumerId,
      );
    } catch (error) {
      if (isClientError(error)) {
        throw error;
      }
      this.logger.error(
        `Error fetching sale by sale number ${saleNumber} for consumer ${consumerId}`,
        errorStack(error),
      );
      throw new HttpException(
        'Error fetching sale',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  async getProductsForSale(
    consumerId: number,
    branchId: number,
    search?: string,
  ) {
    try {
      const where: any = {
        product: { consumer_id: consumerId },
        inventory_items: {
          some: {
            branch_id: branchId,
            quantity: { gt: 0 },
            ...notExpiredWhere(),
          },
        },
      };

      if (search) {
        where.OR = [
          { name: { contains: search, mode: 'insensitive' } },
          { sku: { contains: search, mode: 'insensitive' } },
          { barcode: { contains: search, mode: 'insensitive' } },
          { product: { name: { contains: search, mode: 'insensitive' } } },
          { product: { code: { contains: search, mode: 'insensitive' } } },
        ];
      }

      const variants = await this.prisma.productVariant.findMany({
        where,
        include: {
          product: {
            include: { category: true },
          },
          sale_unit: true,
          inventory_items: {
            where: {
              branch_id: branchId,
              quantity: { gt: 0 },
              ...notExpiredWhere(),
            },
            orderBy: [{ created_at: 'asc' }, { id: 'asc' }], // FIFO
          },
        },
        take: 50, // Limit results for performance
      });

      const result = variants.map((variant) => ({
        id: variant.id,
        name: variant.name,
        sku: variant.sku,
        barcode: variant.barcode,
        brand_id: variant.product.brand_id,
        category_id: variant.product.category_id,
        category_name: variant.product.category?.name,
        regular_price: variant.regular_price,
        wholesale_price: variant.wholesale_price,
        image: variant.image,
        product_name: variant.product.name,
        product_code: variant.product.code,
        unit_name: variant.sale_unit.name,
        unit_allows_decimals: variant.sale_unit.allow_decimals,
        tax_percentage: variant.product.tax || 0,
        tax_method: variant.product.tax_method || 'exclusive',
        // Where the stock sits, so staff can find it straight from search
        locations: collectBatchLocations(variant.inventory_items),
        available_quantity: availableQuantity(variant.inventory_items),
      }));

      return result;
    } catch (error) {
      if (isClientError(error)) {
        throw error;
      }
      this.logger.error(
        `Error fetching products for sale for consumer ${consumerId} and branch ${branchId}`,
        errorStack(error),
      );
      throw new HttpException(
        'Error fetching products',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  async getProductByBarcode(
    consumerId: number,
    branchId: number,
    barcode: string,
  ) {
    try {
      const variant = await this.prisma.productVariant.findFirst({
        where: {
          barcode: barcode,
          product: { consumer_id: consumerId },
          inventory_items: {
            some: {
              branch_id: branchId,
              quantity: { gt: 0 },
              ...notExpiredWhere(),
            },
          },
        },
        include: {
          product: true,
          sale_unit: true,
          inventory_items: {
            where: {
              branch_id: branchId,
              quantity: { gt: 0 },
              ...notExpiredWhere(),
            },
            orderBy: [{ created_at: 'asc' }, { id: 'asc' }], // FIFO
          },
        },
      });

      if (!variant) {
        return null;
      }

      const result = {
        id: variant.id,
        name: variant.name,
        sku: variant.sku,
        barcode: variant.barcode,
        brand_id: variant.product.brand_id,
        regular_price: variant.regular_price,
        wholesale_price: variant.wholesale_price,
        image: variant.image,
        product_name: variant.product.name,
        product_code: variant.product.code,
        unit_name: variant.sale_unit.name,
        unit_allows_decimals: variant.sale_unit.allow_decimals,
        locations: collectBatchLocations(variant.inventory_items),
        available_quantity: availableQuantity(variant.inventory_items),
        tax_percentage: variant.product.tax || 0,
        tax_method: variant.product.tax_method || 'exclusive',
      };

      return result;
    } catch (error) {
      if (isClientError(error)) {
        throw error;
      }
      this.logger.error(
        `Error fetching product by barcode for consumer ${consumerId} and branch ${branchId} and barcode ${barcode}`,
        errorStack(error),
      );
      throw new HttpException(
        'Error fetching product',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  async getSalesStats(consumerId: number, branchId?: number) {
    try {
      const now = new Date();
      const todayStart = new Date(
        now.getFullYear(),
        now.getMonth(),
        now.getDate(),
      );
      const weekStart = new Date(
        now.getFullYear(),
        now.getMonth(),
        now.getDate() - now.getDay(),
      );
      const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);

      const baseWhere: any = {
        consumer_id: consumerId,
        sale_type: 'sale',
        payment_status: { not: 'cancelled' },
        deleted_at: null,
      };

      if (branchId) {
        baseWhere.branch_id = branchId;
      }

      const [todayStats, weekStats, monthStats] = await Promise.all(
        [todayStart, weekStart, monthStart].map((from) =>
          this.prisma.sale.aggregate({
            where: countedWhenSavedIn(baseWhere, { gte: from }),
            _count: true,
            _sum: { total_amount: true },
          }),
        ),
      );
      // Online orders of the Online Store count from their confirmation (D-091)
      const [todayOrders, weekOrders, monthOrders] = await Promise.all(
        [todayStart, weekStart, monthStart].map((from) =>
          orderTotals(this.prisma, baseWhere, { gte: from }),
        ),
      );

      // Get top products
      const topProducts = await this.prisma.saleItem.groupBy({
        by: ['variant_id'],
        where: {
          sale: { ...baseWhere, AND: [countedInPeriod({ gte: monthStart })] },
        },
        _sum: {
          quantity: true,
          line_total: true,
        },
        orderBy: [{ _sum: { quantity: 'desc' } }, { variant_id: 'asc' }],
        take: 10,
      });

      const topProductsWithDetails = await Promise.all(
        topProducts.map(async (item) => {
          const variant = await this.prisma.productVariant.findUnique({
            where: { id: item.variant_id },
            include: { product: true },
          });
          return {
            variant_id: item.variant_id,
            variant_name: variant?.name || 'Unknown',
            product_name: variant?.product?.name || 'Unknown',
            total_quantity: item._sum.quantity || 0,
            total_amount: item._sum.line_total || 0,
          };
        }),
      );

      const [todayRefunds, weekRefunds, monthRefunds] = await Promise.all(
        [todayStart, weekStart, monthStart].map((from) =>
          this.prisma.return.aggregate({
            where: {
              consumer_id: consumerId,
              ...(branchId ? { branch_id: branchId } : {}),
              return_date: { gte: from },
            },
            _sum: { total_refund: true },
          }),
        ),
      );

      const todayAmount =
        Number(todayStats._sum.total_amount || 0) + todayOrders.total;
      const weekAmount =
        Number(weekStats._sum.total_amount || 0) + weekOrders.total;
      const monthAmount =
        Number(monthStats._sum.total_amount || 0) + monthOrders.total;
      const todayRefund = Number(todayRefunds._sum.total_refund || 0);
      const weekRefund = Number(weekRefunds._sum.total_refund || 0);
      const monthRefund = Number(monthRefunds._sum.total_refund || 0);

      return {
        today_sales: (todayStats._count || 0) + todayOrders.count,
        today_amount: todayAmount,
        today_refund: todayRefund,
        today_cancelled: todayOrders.cancelledTotal,
        today_net_amount:
          todayAmount - todayRefund - todayOrders.cancelledTotal,
        week_sales: (weekStats._count || 0) + weekOrders.count,
        week_amount: weekAmount,
        week_refund: weekRefund,
        week_cancelled: weekOrders.cancelledTotal,
        week_net_amount: weekAmount - weekRefund - weekOrders.cancelledTotal,
        month_sales: (monthStats._count || 0) + monthOrders.count,
        month_amount: monthAmount,
        month_refund: monthRefund,
        month_cancelled: monthOrders.cancelledTotal,
        month_net_amount:
          monthAmount - monthRefund - monthOrders.cancelledTotal,
        top_products: topProductsWithDetails,
      };
    } catch (error) {
      if (isClientError(error)) {
        throw error;
      }
      this.logger.error(
        `Error fetching sales stats for consumer ${consumerId} and branch ${branchId}`,
        errorStack(error),
      );
      throw new HttpException(
        'Error fetching sales stats',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  async getEODReport(
    consumerId: number,
    eodDto: EODReportDto,
  ): Promise<EODReportResponse> {
    try {
      // Parse date or use current date
      let reportDate: Date;
      if (eodDto.date) {
        const [y, m, d] = eodDto.date.split('-').map(Number);
        reportDate = new Date(y, m - 1, d || 1);
      } else {
        reportDate = new Date();
      }

      const period = eodDto.period ?? 'day';
      let startOfDay: Date;
      let endOfDay: Date;
      if (period === 'all') {
        startOfDay = new Date(0);
        endOfDay = new Date(
          reportDate.getFullYear(),
          reportDate.getMonth(),
          reportDate.getDate(),
          23,
          59,
          59,
          999,
        );
      } else if (period === 'month') {
        startOfDay = new Date(
          reportDate.getFullYear(),
          reportDate.getMonth(),
          1,
          0,
          0,
          0,
          0,
        );
        endOfDay = new Date(
          reportDate.getFullYear(),
          reportDate.getMonth() + 1,
          0,
          23,
          59,
          59,
          999,
        );
      } else {
        startOfDay = new Date(
          reportDate.getFullYear(),
          reportDate.getMonth(),
          reportDate.getDate(),
          0,
          0,
          0,
          0,
        );
        endOfDay = new Date(
          reportDate.getFullYear(),
          reportDate.getMonth(),
          reportDate.getDate(),
          23,
          59,
          59,
          999,
        );
      }

      // The shop's sales, whatever the day; each query below says which day counts
      const reportRange = { gte: startOfDay, lte: endOfDay };
      const base: any = {
        sale_type: SaleType.SALE, // Only include actual sales in EOD, not quotations
        consumer_id: consumerId,
        deleted_at: null,
      };

      if (eodDto.branch_id) {
        base.branch_id = eodDto.branch_id;
      }

      // Get branch name if specific branch selected
      let branchName: string | undefined;
      if (eodDto.branch_id) {
        const branch = await this.prisma.branch.findUnique({
          where: { id: eodDto.branch_id, consumer_id: consumerId },
          select: { name: true },
        });
        if (!branch) throw new NotFoundException('Branch not found');
        branchName = branch.name;
      }

      const saleInclude = {
        payments: { orderBy: { id: 'asc' } },
        returns_as_original: {
          select: { due_reduction: true, return_date: true },
        },
        items: {
          orderBy: { id: 'asc' },
          include: {
            variant: {
              include: {
                product: true,
              },
            },
          },
        },
      } satisfies Prisma.SaleInclude;

      // Get all sales for the day
      const savedSales = await this.prisma.sale.findMany({
        where: countedWhenSavedIn(base, reportRange),
        orderBy: { id: 'asc' },
        include: saleInclude,
      });

      // Online orders of the Online Store: a spell confirmed in the period is one of its sales, dated at the
      // confirmation; a spell that ended in the period comes off it, like a return (D-091)
      const spells = await this.prisma.saleRevenuePeriod.findMany({
        where: {
          OR: [{ confirmed_at: reportRange }, { reversed_at: reportRange }],
          sale: base,
        },
        orderBy: { id: 'asc' },
        select: { sale_id: true, confirmed_at: true, reversed_at: true },
      });
      const orders = spells.length
        ? await this.prisma.sale.findMany({
            where: { id: { in: spells.map((spell) => spell.sale_id) } },
            orderBy: { id: 'asc' },
            include: saleInclude,
          })
        : [];
      const orderById = new Map(orders.map((order) => [order.id, order]));
      const inPeriod = (at: Date | null) =>
        !!at && at >= startOfDay && at <= endOfDay;
      type PeriodSale = (typeof savedSales)[number] & {
        /** Cancelled again before the period ended: it counted, is owed nothing and is taken off below */
        takenOff?: boolean;
      };
      const sales: PeriodSale[] = [
        ...savedSales,
        ...spells
          .filter((spell) => inPeriod(spell.confirmed_at))
          .map((spell) => ({
            ...orderById.get(spell.sale_id)!,
            sale_date: spell.confirmed_at,
            takenOff: !!spell.reversed_at && spell.reversed_at <= endOfDay,
          })),
      ];
      const cancelledOrders = spells
        .filter((spell) => inPeriod(spell.reversed_at))
        .map((spell) => orderById.get(spell.sale_id)!);
      const cancelledAmount = cancelledOrders.reduce(
        (sum, sale) => sum + Number(sale.total_amount),
        0,
      );
      const cancelledShipping = cancelledOrders.reduce(
        (sum, sale) => sum + Number(sale.shipping_cost || 0),
        0,
      );

      // Returns are counted in the period they were refunded in — the original
      // sale may be older. A day-end report has to match the drawer, and the
      // drawer was emptied by today's refunds, not by today's sales alone.
      const returns = await this.prisma.return.findMany({
        where: {
          consumer_id: consumerId,
          return_date: { gte: startOfDay, lte: endOfDay },
          ...(eodDto.branch_id ? { branch_id: eodDto.branch_id } : {}),
        },
        orderBy: { id: 'asc' },
        include: {
          payments: { orderBy: { id: 'asc' } },
          items: {
            orderBy: { id: 'asc' },
            include: {
              sale_item: {
                select: { id: true, quantity: true, line_total: true },
              },
              variant: { include: { product: { select: { name: true } } } },
            },
          },
        },
      });

      // Money given back to the gateway for cancelled web orders (D-134), on the day the gateway confirmed it. The payment that
      // was taken stays in the day it was taken, so the refund comes off net money collected, never off net sale.
      const cancelRefunds = await cancelRefundsIn(
        this.prisma,
        consumerId,
        { gte: startOfDay, lte: endOfDay },
        eodDto.branch_id,
      );
      const cancelRefundsTotal = sumRefunds(cancelRefunds.confirmed);
      const pendingCancelRefunds = sumRefunds(cancelRefunds.pending);

      const operationalCosts = await this.prisma.operationalCost.findMany({
        where: {
          consumer_id: consumerId,
          incurred_on: {
            gte: new Date(`${toLocalDateString(startOfDay)}T00:00:00.000Z`),
            lte: new Date(`${toLocalDateString(endOfDay)}T00:00:00.000Z`),
          },
          ...(eodDto.branch_id ? { branch_id: eodDto.branch_id } : {}),
        },
        include: { branch: { select: { name: true } } },
        orderBy: [{ incurred_on: 'desc' }, { id: 'desc' }],
      });
      const totalOperationalCosts = operationalCosts.reduce(
        (sum, cost) => sum + Number(cost.amount),
        0,
      );

      // Get all payments recorded in this period (checkout payments on today's sales
      // plus customer partial/due payments collected today on older sales)
      const periodPayments = await this.prisma.salePayment.findMany({
        where: {
          created_at: { gte: startOfDay, lte: endOfDay },
          sale: {
            consumer_id: consumerId,
            deleted_at: null,
            sale_type: SaleType.SALE,
            ...(eodDto.branch_id ? { branch_id: eodDto.branch_id } : {}),
          },
        },
        orderBy: { id: 'asc' },
        include: {
          sale: {
            select: {
              id: true,
              sale_number: true,
              sale_date: true,
              total_amount: true,
              delivery_partner_id: true,
              delivery_partner: true,
              stock_mode: true,
              // The spell that still counted when the period ended, if any
              revenue_periods: {
                where: {
                  confirmed_at: { lte: endOfDay },
                  OR: [
                    { reversed_at: null },
                    { reversed_at: { gt: endOfDay } },
                  ],
                },
                select: { id: true },
                take: 1,
              },
            },
          },
        },
      });

      // Merge payments: combine periodPayments with any payments in sales.payments
      const allPeriodPaymentsMap = new Map<number, any>();
      periodPayments.forEach((p) => allPeriodPaymentsMap.set(p.id, p));

      sales.forEach((s) => {
        if (s.payments && s.payments.length > 0) {
          s.payments.forEach((p) => {
            const pCreated = new Date(p.created_at);
            if (pCreated >= startOfDay && pCreated <= endOfDay) {
              if (!allPeriodPaymentsMap.has(p.id)) {
                allPeriodPaymentsMap.set(p.id, {
                  ...p,
                  sale: {
                    id: s.id,
                    sale_number: s.sale_number,
                    sale_date: s.sale_date,
                    total_amount: s.total_amount,
                    delivery_partner_id: s.delivery_partner_id,
                    delivery_partner: s.delivery_partner,
                  },
                });
              }
            }
          });
        }
      });

      const collectedPaymentsList = Array.from(allPeriodPaymentsMap.values());
      const periodSaleIds = new Set(sales.map((s) => s.id));

      // Calculate sales summary statistics (Accrual / Invoiced basis)
      const totalSales = sales.length;
      // Returns lower the stored sale total only when they cancel due. Restore
      // the invoice here, then recognise every return in its own reporting period.
      const invoiceAmount = (sale: (typeof sales)[number]) =>
        Number(sale.total_amount) +
        (sale.returns_as_original ?? []).reduce(
          (sum, ret) => sum + Number(ret.due_reduction),
          0,
        );
      const dueAtEnd = (sale: (typeof sales)[number]) => {
        if (sale.takenOff) return { balance: 0, status: 'cancelled' };
        const cancelled = (sale.returns_as_original ?? [])
          .filter((ret) => ret.return_date <= endOfDay)
          .reduce((sum, ret) => sum + Number(ret.due_reduction), 0);
        const paid = (sale.payments ?? [])
          .filter((p) => new Date(p.created_at) <= endOfDay)
          .reduce((sum, p) => sum + Number(p.amount), 0);
        const balance = Math.max(0, invoiceAmount(sale) - cancelled - paid);
        return {
          balance,
          status: balance <= 0.001 ? 'paid' : paid > 0 ? 'partial' : 'due',
        };
      };
      const totalAmount = sales.reduce(
        (sum, sale) => sum + invoiceAmount(sale),
        0,
      );
      const grossSubtotal = sales.reduce(
        (sum, sale) => sum + Number(sale.subtotal || 0),
        0,
      );
      // discount_amount already includes the promotion discount
      // (average + special + promotion), so adding promotion_discount again
      // counted every promotion twice
      const totalDiscount = sales.reduce(
        (sum, sale) => sum + Number(sale.discount_amount || 0),
        0,
      );
      const totalTax = sales.reduce(
        (sum, sale) => sum + Number(sale.tax_amount || 0),
        0,
      );
      const totalShipping = sales.reduce(
        (sum, sale) => sum + Number(sale.shipping_cost || 0),
        0,
      );
      // What delivery partners charge the shop, on the same terms as the partner
      // ledger: delivery charge and COD fee once delivered, the return charge
      // (kept in delivery_charge) once returned.
      const chargePostings =
        await this.prisma.deliveryPartnerTransaction.groupBy({
          by: ['partner_id', 'type'],
          where: {
            consumer_id: consumerId,
            created_at: { gte: startOfDay, lte: endOfDay },
            type: { in: ['DELIVERY_CHARGE', 'COD_FEE', 'RETURN_CHARGE'] },
            ...(eodDto.branch_id
              ? { sale: { branch_id: eodDto.branch_id } }
              : {}),
          },
          _sum: { amount: true },
          orderBy: [{ partner_id: 'asc' }, { type: 'asc' }],
        });
      // Ledger charges are negative; corrections reverse them in the posting period.
      const partnerCharges = (chargePostings ?? []).reduce(
        (sum, row) => sum - Number(row._sum.amount ?? 0),
        0,
      );
      const totalItemsSold = sales.reduce(
        (sum, sale) =>
          sum +
          sale.items.reduce(
            (itemSum, item) => itemSum + asQty(item.quantity),
            0,
          ),
        0,
      );

      const totalReturns = returns.length;
      const totalRefund = returns.reduce(
        (sum, record) => sum + Number(record.total_refund),
        0,
      );
      const dueReduced = returns.reduce(
        (sum, ret) => sum + Number(ret.due_reduction ?? 0),
        0,
      );
      const totalReturnedValue = returns.reduce(
        (sum, ret) =>
          sum +
          Number(ret.total_refund) +
          Number(ret.total_exchange) +
          Number(ret.due_reduction ?? 0),
        0,
      );
      // Shipping is the part of a return not attributable to its product lines.
      const shippingRefunded = returns.reduce((sum, ret) => {
        const itemValue = ret.items.reduce(
          (value, item) =>
            value +
            (item.sale_item?.quantity
              ? (Number(item.sale_item.line_total) * asQty(item.quantity)) /
                asQty(item.sale_item.quantity)
              : 0),
          0,
        );
        return (
          sum +
          Math.max(
            0,
            Number(ret.total_refund) +
              Number(ret.total_exchange) +
              Number(ret.due_reduction ?? 0) -
              itemValue,
          )
        );
      }, 0);
      const shippingMargin =
        totalShipping - shippingRefunded - cancelledShipping - partnerCharges;
      const totalItemsReturned = returns.reduce(
        (sum, record) =>
          sum +
          record.items.reduce((total, item) => total + asQty(item.quantity), 0),
        0,
      );

      // Get unique products sold
      const uniqueProductIds = new Set();
      sales.forEach((sale) => {
        sale.items.forEach((item) => {
          uniqueProductIds.add(item.variant_id);
        });
      });

      // Payment method breakdown for all payments collected in this period
      const paymentMethodMap = new Map<
        string,
        { total_amount: number; transaction_count: number }
      >();

      let cashSales = 0;
      let digitalSales = 0;
      let rewardPointSales = 0;
      let exchangeSales = 0;
      let partnerCollected = 0;
      let periodSalesCollected = 0;
      let dueCollected = 0;
      // Money taken for online orders that don't count as sales (not confirmed, or cancelled)
      let advanceCollected = 0;

      collectedPaymentsList.forEach((payment) => {
        const method = payment.payment_method;
        const amt = Number(payment.amount);

        const existing = paymentMethodMap.get(method) || {
          total_amount: 0,
          transaction_count: 0,
        };
        paymentMethodMap.set(method, {
          total_amount: existing.total_amount + amt,
          transaction_count: existing.transaction_count + 1,
        });

        if (method === 'CASH') {
          cashSales += amt;
        } else if (method === 'CREDIT') {
          rewardPointSales += amt;
        } else if (method === 'EXCHANGE') {
          exchangeSales += amt;
        } else if (method === 'DELIVERY_PARTNER') {
          // The customer has paid, but the money is still with the partner
          partnerCollected += amt;
        } else {
          digitalSales += amt;
        }

        if (periodSaleIds.has(payment.sale_id)) {
          periodSalesCollected += amt;
        } else if (
          payment.sale?.stock_mode === 'HOLD_THEN_DEDUCT' &&
          !payment.sale.revenue_periods?.length
        ) {
          advanceCollected += amt;
        } else {
          dueCollected += amt;
        }
      });

      const paymentMethodBreakdown: PaymentMethodBreakdown[] = Array.from(
        paymentMethodMap.entries(),
      ).map(([method, data]) => ({
        payment_method: method,
        total_amount: data.total_amount,
        transaction_count: data.transaction_count,
      }));

      const returnPaymentMap = new Map<
        string,
        { total_amount: number; transaction_count: number }
      >();

      returns.forEach((record) => {
        record.payments.forEach((payment) => {
          const method = payment.payment_method;
          const existing = returnPaymentMap.get(method) || {
            total_amount: 0,
            transaction_count: 0,
          };
          returnPaymentMap.set(method, {
            total_amount: existing.total_amount + Number(payment.amount),
            transaction_count: existing.transaction_count + 1,
          });
        });
      });

      const returnPaymentBreakdown: PaymentMethodBreakdown[] = Array.from(
        returnPaymentMap.entries(),
      ).map(([method, data]) => ({
        payment_method: method,
        total_amount: data.total_amount,
        transaction_count: data.transaction_count,
      }));

      // Returned units per variant. ReturnItem carries no money of its own, so
      // the refunded value is the returned share of the original line total.
      const returnsByVariant = new Map<
        number,
        {
          quantity: number;
          amount: number;
          variant_name: string;
          product_name: string;
          sku?: string;
        }
      >();

      returns.forEach((record) => {
        record.items.forEach((item) => {
          const originalQty = Number(item.sale_item?.quantity) || 0;
          const ratio =
            originalQty > 0 ? asQty(item.quantity) / originalQty : 0;
          const amount = Number(item.sale_item?.line_total || 0) * ratio;

          const existing = returnsByVariant.get(item.variant_id) || {
            quantity: 0,
            amount: 0,
            variant_name: item.variant.name,
            product_name: item.variant.product.name,
            sku: item.variant.sku || undefined,
          };
          returnsByVariant.set(item.variant_id, {
            ...existing,
            quantity: existing.quantity + asQty(item.quantity),
            amount: existing.amount + amount,
          });
        });
      });

      // Units of orders cancelled in the period, taken off beside the returns
      const cancelledByVariant = new Map<
        number,
        {
          quantity: number;
          amount: number;
          variant_name: string;
          product_name: string;
          sku?: string;
        }
      >();
      cancelledOrders.forEach((sale) => {
        sale.items.forEach((item) => {
          const existing = cancelledByVariant.get(item.variant_id) || {
            quantity: 0,
            amount: 0,
            variant_name: item.variant.name,
            product_name: item.variant.product.name,
            sku: item.variant.sku || undefined,
          };
          cancelledByVariant.set(item.variant_id, {
            ...existing,
            quantity: existing.quantity + asQty(item.quantity),
            amount: existing.amount + Number(item.line_total),
          });
        });
      });

      // Product sales statistics
      const productSalesMap = new Map<
        number,
        {
          variant_name: string;
          product_name: string;
          sku?: string;
          quantity_sold: number;
          total_amount: number;
        }
      >();

      sales.forEach((sale) => {
        sale.items.forEach((item) => {
          const existing = productSalesMap.get(item.variant_id) || {
            variant_name: item.variant.name,
            product_name: item.variant.product.name,
            sku: item.variant.sku || undefined,
            quantity_sold: 0,
            total_amount: 0,
          };

          productSalesMap.set(item.variant_id, {
            ...existing,
            quantity_sold: existing.quantity_sold + asQty(item.quantity),
            total_amount: existing.total_amount + Number(item.line_total),
          });
        });
      });

      // A product returned today may have been sold in an earlier period, so it
      // needs a row of its own rather than being dropped from the report.
      [...returnsByVariant, ...cancelledByVariant].forEach(
        ([variantId, data]) => {
          if (productSalesMap.has(variantId)) return;
          productSalesMap.set(variantId, {
            variant_name: data.variant_name,
            product_name: data.product_name,
            sku: data.sku,
            quantity_sold: 0,
            total_amount: 0,
          });
        },
      );

      const productSales: ProductSalesStats[] = Array.from(
        productSalesMap.entries(),
      )
        .map(([variantId, data]) => {
          const returned = returnsByVariant.get(variantId);
          const refundAmount = returned?.amount ?? 0;
          const cancelled = cancelledByVariant.get(variantId);
          const takenOff = cancelled?.amount ?? 0;

          return {
            variant_id: variantId,
            variant_name: data.variant_name,
            product_name: data.product_name,
            sku: data.sku,
            quantity_sold: data.quantity_sold,
            total_amount: data.total_amount,
            average_unit_price: data.quantity_sold
              ? data.total_amount / data.quantity_sold
              : returned?.quantity
                ? refundAmount / returned.quantity
                : cancelled?.quantity
                  ? takenOff / cancelled.quantity
                  : 0,
            quantity_returned: returned?.quantity ?? 0,
            refund_amount: refundAmount,
            quantity_cancelled: cancelled?.quantity ?? 0,
            cancelled_amount: takenOff,
            net_amount: data.total_amount - refundAmount - takenOff,
          };
        })
        .sort((a, b) => b.total_amount - a.total_amount); // Sort by total amount descending

      // Hourly sales breakdown
      const hourlySalesMap = new Map<
        number,
        { sales_count: number; total_amount: number }
      >();
      for (let hour = 0; hour < 24; hour++) {
        hourlySalesMap.set(hour, { sales_count: 0, total_amount: 0 });
      }

      sales.forEach((sale) => {
        const hour = new Date(sale.sale_date).getHours();
        const existing = hourlySalesMap.get(hour)!;
        hourlySalesMap.set(hour, {
          sales_count: existing.sales_count + 1,
          total_amount: existing.total_amount + invoiceAmount(sale),
        });
      });

      const hourlySales = Array.from(hourlySalesMap.entries()).map(
        ([hour, data]) => ({
          hour,
          sales_count: data.sales_count,
          total_amount: data.total_amount,
        }),
      );

      // Payment status breakdown
      const paymentStatusMap = new Map<
        string,
        { count: number; total_amount: number }
      >();
      sales.forEach((sale) => {
        const { status } = dueAtEnd(sale);
        const existing = paymentStatusMap.get(status) || {
          count: 0,
          total_amount: 0,
        };
        paymentStatusMap.set(status, {
          count: existing.count + 1,
          total_amount: existing.total_amount + invoiceAmount(sale),
        });
      });

      const paymentStatusBreakdown = Array.from(paymentStatusMap.entries()).map(
        ([status, data]) => ({
          status,
          count: data.count,
          total_amount: data.total_amount,
        }),
      );

      // Calculate due amounts on sales created in this period
      let totalDue = 0;
      let dueSalesCount = 0;

      sales.forEach((sale) => {
        const { balance } = dueAtEnd(sale);
        if (balance > 0.001) {
          totalDue += balance;
          dueSalesCount += 1;
        }
      });

      // Money delivery partners paid the shop (or the shop paid them) in the period.
      // Payouts belong to no branch, so a single-branch report leaves them out.
      const partnerMoney = eodDto.branch_id
        ? []
        : await this.prisma.deliveryPartnerSettlement.groupBy({
            by: ['partner_id', 'direction', 'payment_method'],
            where: {
              consumer_id: consumerId,
              voided_at: null,
              settlement_date: { gte: startOfDay, lte: endOfDay },
            },
            _sum: { amount: true },
          });
      const partnerSum = (direction: string, cashOnly: boolean) =>
        (partnerMoney ?? [])
          .filter(
            (row) =>
              row.direction === direction &&
              (!cashOnly || row.payment_method === 'CASH'),
          )
          .reduce((sum, row) => sum + Number(row._sum.amount ?? 0), 0);
      const partnerPayoutsReceived = partnerSum('RECEIVED', false);
      const partnerPayoutsCash = partnerSum('RECEIVED', true);
      const partnerPaymentsMade = partnerSum('PAID', false);
      const partnerPaymentsCash = partnerSum('PAID', true);

      // Online (delivery) and shop (counter) sales, kept apart
      const onlineSales = sales.filter((sale) => sale.is_online_order);
      const onlineSalesAmount = onlineSales.reduce(
        (sum, sale) => sum + invoiceAmount(sale),
        0,
      );

      // One row per delivery partner: this period's orders and charges, what
      // the partner paid over in the period, and what is still owed right now.
      const partnerRows = new Map<number, DeliveryPartnerReportRow>();
      const rowFor = (id: number, name: string) => {
        let row = partnerRows.get(id);
        if (!row) {
          row = {
            partner_id: id,
            partner_name: name,
            orders_delivered: 0,
            orders_returned: 0,
            orders_on_the_way: 0,
            cod_collected: 0,
            charges: 0,
            paid_over: 0,
            paid_by_shop: 0,
            balance: null,
          };
          partnerRows.set(id, row);
        }
        return row;
      };
      // An order confirmed, cancelled and confirmed again in the period is listed twice above, but is one parcel
      const parcels = new Map(onlineSales.map((sale) => [sale.id, sale]));
      parcels.forEach((sale) => {
        if (!sale.delivery_partner_id) return;
        const row = rowFor(
          sale.delivery_partner_id,
          sale.delivery_partner || 'Delivery partner',
        );
        if (sale.online_order_status === 'DELIVERED') {
          row.orders_delivered += 1;
        } else if (sale.online_order_status === 'RETURNED') {
          row.orders_returned += 1;
        } else if (sale.online_order_status !== 'CANCELLED' && !sale.takenOff) {
          row.orders_on_the_way += 1;
        }
      });
      collectedPaymentsList.forEach((payment) => {
        if (payment.payment_method !== 'DELIVERY_PARTNER') return;
        const partnerId = payment.sale?.delivery_partner_id;
        if (partnerId) {
          rowFor(
            partnerId,
            payment.sale.delivery_partner || 'Delivery partner',
          ).cod_collected += Number(payment.amount);
        }
      });
      (chargePostings ?? []).forEach((posting) => {
        rowFor(posting.partner_id, 'Delivery partner').charges -= Number(
          posting._sum.amount ?? 0,
        );
      });
      // Resolve names for charge-only rows in branch reports as well.
      if (eodDto.branch_id && partnerRows.size) {
        const names = await this.prisma.deliveryPartner.findMany({
          where: {
            consumer_id: consumerId,
            id: { in: [...partnerRows.keys()] },
          },
          select: { id: true, name: true },
        });
        (names ?? []).forEach((partner) => {
          partnerRows.get(partner.id)!.partner_name = partner.name;
        });
      }
      if (!eodDto.branch_id) {
        const ids = new Set<number>(partnerRows.keys());
        (partnerMoney ?? []).forEach((m) => ids.add(m.partner_id));
        const allBalances =
          (await this.prisma.deliveryPartnerTransaction.groupBy({
            by: ['partner_id'],
            where: { consumer_id: consumerId },
            _sum: { amount: true },
          })) ?? [];
        allBalances.forEach((b) => {
          if (Number(b._sum.amount ?? 0) !== 0) ids.add(b.partner_id);
        });
        const partnerNames = new Map(
          (
            (await this.prisma.deliveryPartner.findMany({
              where: { consumer_id: consumerId, id: { in: [...ids] } },
              select: { id: true, name: true },
            })) ?? []
          ).map((p) => [p.id, p.name]),
        );
        ids.forEach((id) => {
          const row = rowFor(id, partnerNames.get(id) ?? 'Delivery partner');
          row.partner_name = partnerNames.get(id) ?? row.partner_name;
          row.balance = Number(
            allBalances.find((b) => b.partner_id === id)?._sum.amount ?? 0,
          );
        });
        (partnerMoney ?? []).forEach((m) => {
          const row = partnerRows.get(m.partner_id)!;
          const amount = Number(m._sum.amount ?? 0);
          if (m.direction === 'RECEIVED') row.paid_over += amount;
          else if (m.direction === 'PAID') row.paid_by_shop += amount;
        });
      }
      const deliveryPartners = [...partnerRows.values()].sort((a, b) =>
        a.partner_name.localeCompare(b.partner_name),
      );

      // Liquid money received from sales (Physical Cash + Digital Card/MFS/Bank)
      const salesMoneyCollected = cashSales + digitalSales;
      // ... plus what partners paid over for cash they collected on the shop's behalf
      const realMoneyCollected = salesMoneyCollected + partnerPayoutsReceived;
      const totalCollected =
        salesMoneyCollected +
        rewardPointSales +
        exchangeSales +
        partnerCollected;

      // Count the overlap only when an exchange tender was actually collected
      // on the linked replacement sale in this period, not merely invoiced then.
      const exchangeTenderLeft = new Map<number, number>();
      collectedPaymentsList
        .filter((p) => p.payment_method === 'EXCHANGE')
        .forEach((p) => {
          exchangeTenderLeft.set(
            p.sale_id,
            (exchangeTenderLeft.get(p.sale_id) ?? 0) + Number(p.amount),
          );
        });
      let uniqueExchanges = exchangeSales;
      const totalExchangeReturn = returns.reduce((sum, ret) => {
        const value = Number(ret.total_exchange || 0);
        const available = ret.exchange_sale_id
          ? (exchangeTenderLeft.get(ret.exchange_sale_id) ?? 0)
          : 0;
        const overlap = Math.min(value, available);
        if (ret.exchange_sale_id) {
          exchangeTenderLeft.set(ret.exchange_sale_id, available - overlap);
        }
        uniqueExchanges += value - overlap;
        return sum + value;
      }, 0);

      const nonCashSales = totalCollected - cashSales;
      const cashRefunds =
        returnPaymentBreakdown.find((p) => p.payment_method === 'CASH')
          ?.total_amount || 0;
      const creditRefunds =
        returnPaymentBreakdown.find((p) => p.payment_method === 'CREDIT')
          ?.total_amount || 0;
      const digitalRefunds = returnPaymentBreakdown
        .filter(
          (p) =>
            !['CASH', 'CREDIT', 'EXCHANGE', 'DELIVERY_PARTNER'].includes(
              p.payment_method,
            ),
        )
        .reduce((sum, p) => sum + p.total_amount, 0);

      const netCashSales =
        cashSales - cashRefunds + partnerPayoutsCash - partnerPaymentsCash;
      const netMoneyCollected =
        realMoneyCollected -
        cashRefunds -
        digitalRefunds -
        cancelRefundsTotal -
        partnerPaymentsMade;
      const netOperatingCashFlow = netMoneyCollected - totalOperationalCosts;

      const summary: EODSummary = {
        total_sales: totalSales,
        total_amount: totalAmount,
        gross_subtotal: grossSubtotal,
        total_discount: totalDiscount,
        total_tax: totalTax,
        total_shipping: totalShipping,
        online_sales_count: onlineSales.length,
        online_sales_amount: onlineSalesAmount,
        offline_sales_count: totalSales - onlineSales.length,
        offline_sales_amount: totalAmount - onlineSalesAmount,
        partner_delivery_charges: partnerCharges,
        shipping_margin: shippingMargin,
        total_transactions: totalSales,
        total_collected: totalCollected,
        real_money_collected: realMoneyCollected,
        period_sales_collected: periodSalesCollected,
        due_collected: dueCollected,
        advance_collected: advanceCollected,
        cancelled_orders_count: cancelledOrders.length,
        cancelled_orders_amount: cancelledAmount,
        total_due: totalDue,
        due_sales_count: dueSalesCount,
        cash_sales: cashSales,
        digital_sales: digitalSales,
        reward_point_sales: rewardPointSales,
        exchange_sales: exchangeSales,
        delivery_partner_collected: partnerCollected,
        partner_payouts_received: partnerPayoutsReceived,
        partner_payouts_cash: partnerPayoutsCash,
        partner_payments_made: partnerPaymentsMade,
        partner_payments_cash: partnerPaymentsCash,
        total_exchange_return: totalExchangeReturn,
        unique_exchanges: uniqueExchanges,
        non_cash_sales: nonCashSales,
        average_transaction_value:
          totalSales > 0 ? totalAmount / totalSales : 0,
        total_items_sold: totalItemsSold,
        unique_products_sold: uniqueProductIds.size,
        operational_costs: totalOperationalCosts,
        total_returns: totalReturns,
        total_refund: totalRefund,
        total_items_returned: totalItemsReturned,
        // Shipping is not sale revenue: it is reported on its own line
        net_sale_amount:
          totalAmount -
          totalShipping -
          totalReturnedValue +
          shippingRefunded -
          cancelledAmount +
          cancelledShipping,
        total_return_value: totalReturnedValue,
        due_reduced: dueReduced,
        shipping_refunded: shippingRefunded,
        credit_refunds: creditRefunds,
        cash_refunds: cashRefunds,
        digital_refunds: digitalRefunds,
        cancel_refunds: cancelRefundsTotal,
        cancel_refunds_count: cancelRefunds.confirmed.length,
        pending_cancel_refunds: pendingCancelRefunds,
        pending_cancel_refunds_count: cancelRefunds.pending.length,
        net_cash_sales: netCashSales,
        net_money_collected: netMoneyCollected,
        net_operating_result:
          totalAmount -
          totalReturnedValue -
          cancelledAmount -
          partnerCharges -
          totalOperationalCosts,
        net_operating_cash_flow: netOperatingCashFlow,
      };

      return {
        date: toLocalDateString(reportDate),
        period,
        period_start: toLocalDateString(startOfDay),
        period_end: toLocalDateString(endOfDay),
        branch_name: branchName,
        summary,
        delivery_partners: deliveryPartners,
        payment_method_breakdown: paymentMethodBreakdown,
        return_payment_breakdown: returnPaymentBreakdown,
        cancel_refund_breakdown: cancelRefunds.confirmed.length
          ? [
              {
                payment_method: 'ONLINE_GATEWAY',
                total_amount: cancelRefundsTotal,
                transaction_count: cancelRefunds.confirmed.length,
              },
            ]
          : [],
        product_sales: productSales,
        hourly_sales: hourlySales,
        payment_status_breakdown: paymentStatusBreakdown,
        operational_costs: operationalCosts.map((cost) => ({
          id: cost.id,
          name: cost.name,
          amount: Number(cost.amount),
          incurred_on: cost.incurred_on.toISOString().split('T')[0],
          branch_name: cost.branch?.name,
        })),
      };
    } catch (error) {
      if (isClientError(error)) {
        throw error;
      }
      this.logger.error(
        `Error generating EOD report for consumer ${consumerId} and branch ${eodDto.branch_id} and date ${eodDto.date}`,
        errorStack(error),
      );
      throw new HttpException(
        'Error generating EOD report',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  private async assertItemPromotionDiscounts(
    createSaleDto: CreateSaleDto,
    consumerId: number,
  ): Promise<void> {
    const discountByPromotion = new Map<number, number>();
    for (const item of createSaleDto.items) {
      const discount = Number(item.promotion_discount_amount) || 0;
      if (discount <= 0) continue;

      const promotionId =
        item.applied_promotion_id ?? createSaleDto.applied_promotion_id;
      if (!promotionId) {
        throw new BadRequestException(
          `Promotion discount on variant ${item.variant_id} has no promotion`,
        );
      }
      discountByPromotion.set(
        promotionId,
        (discountByPromotion.get(promotionId) || 0) + discount,
      );
    }

    // Same base the POS evaluates promotions on: catalog price × quantity,
    // before tax and discounts (the sent line_total is already discounted)
    const cart = createSaleDto.items.map((item) => ({
      variant_id: item.variant_id,
      quantity: item.quantity,
      unit_price: item.unit_price,
      line_total: Number(item.unit_price) * Number(item.quantity),
    }));

    for (const [promotionId, claimed] of discountByPromotion) {
      const evaluation =
        await this.promotionsService.assertAndCalculateDiscount(
          promotionId,
          consumerId,
          createSaleDto.branch_id,
          createSaleDto.customer_id,
          cart,
        );
      const allowed = Number(evaluation.discount_amount) || 0;
      if (claimed > allowed + 0.02) {
        throw new BadRequestException(
          `Promotion discount (${claimed.toFixed(2)}) exceeds what the promotion allows (${allowed.toFixed(2)})`,
        );
      }
    }
  }

  private async generateSaleNumber(
    consumerId: number,
    client: Prisma.TransactionClient = this.prisma,
  ): Promise<string> {
    try {
      const today = new Date();
      const year = today.getFullYear();
      const month = String(today.getMonth() + 1).padStart(2, '0');
      const day = String(today.getDate()).padStart(2, '0');

      const prefix = `SAL-${year}${month}${day}`;

      // Find the latest sale number for today
      const latestSale = await client.sale.findFirst({
        where: {
          consumer_id: consumerId,
          sale_number: { startsWith: prefix },
          sale_type: SaleType.SALE, // Only count actual sales, not quotations
        },
        orderBy: { sale_number: 'desc' },
      });

      let sequenceNumber = 1;
      if (latestSale) {
        const lastSequence = latestSale.sale_number.split('-').pop();
        sequenceNumber = parseInt(lastSequence || '0') + 1;
      }

      return `${prefix}-${String(sequenceNumber).padStart(4, '0')}`;
    } catch (error) {
      if (isClientError(error)) {
        throw error;
      }
      this.logger.error(
        `Error generating sale number for consumer ${consumerId}`,
        errorStack(error),
      );
      throw new HttpException(
        'Error generating sale number',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  private async generateQuotationNumber(
    consumerId: number,
    client: Prisma.TransactionClient = this.prisma,
  ): Promise<string> {
    try {
      const today = new Date();
      const year = today.getFullYear();
      const month = String(today.getMonth() + 1).padStart(2, '0');
      const day = String(today.getDate()).padStart(2, '0');

      const prefix = `QUO-${year}${month}${day}`;

      // Find the latest quotation number for today
      const latestQuotation = await client.sale.findFirst({
        where: {
          consumer_id: consumerId,
          sale_number: { startsWith: prefix },
          sale_type: SaleType.QUOTATION,
        },
        orderBy: { sale_number: 'desc' },
      });

      let sequenceNumber = 1;
      if (latestQuotation) {
        const lastSequence = latestQuotation.sale_number.split('-').pop();
        sequenceNumber = parseInt(lastSequence || '0') + 1;
      }

      return `${prefix}-${String(sequenceNumber).padStart(4, '0')}`;
    } catch (error) {
      if (isClientError(error)) {
        throw error;
      }
      this.logger.error(
        `Error generating quotation number for consumer ${consumerId}`,
        errorStack(error),
      );
      throw new HttpException(
        'Error generating quotation number',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  /**
   * Sale rows are never rewritten when a return happens, so the gross totals
   * alone never move after a refund. Refunds booked against the sales in scope
   * are aggregated alongside them and reported as total_refund / net_amount.
   */
  private async calculateSummaryStats(listed: any) {
    try {
      // The listing shows every order; its totals only the sales that count today (D-091)
      const where = { AND: [listed, countedNow()] };
      const [stats, refunds] = await Promise.all([
        this.prisma.sale.aggregate({
          where,
          _count: true,
          _sum: { total_amount: true, received_amount: true },
          _avg: { total_amount: true },
        }),
        this.prisma.return.aggregate({
          where: { original_sale: where },
          _count: true,
          _sum: { total_refund: true },
        }),
      ]);

      const totalAmount = Number(stats._sum.total_amount || 0);
      const totalReceived = Number(stats._sum.received_amount || 0);
      const totalDue = Math.max(0, totalAmount - totalReceived);
      const totalRefund = Number(refunds._sum.total_refund || 0);

      return {
        total_sales: stats._count || 0,
        total_amount: totalAmount,
        total_received: totalReceived,
        total_due: totalDue,
        average_sale: Number(stats._avg.total_amount || 0),
        total_refund: totalRefund,
        return_count: refunds._count || 0,
        net_amount: totalAmount - totalRefund,
      };
    } catch (error) {
      if (isClientError(error)) {
        throw error;
      }
      this.logger.error(`Error calculating summary stats`, errorStack(error));
      throw new HttpException(
        'Error calculating summary stats',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  // ========== QUOTATION METHODS ==========

  async findAllQuotations(filters: SaleListFiltersDto, consumerId: number) {
    try {
      const {
        page = 1,
        limit = 20,
        search,
        branch_id,
        date_from,
        date_to,
        sort_by = 'created_at',
        sort_order = 'desc',
        source,
      } = filters;

      const skip = (page - 1) * limit;

      const where: any = {
        consumer_id: consumerId,
        sale_type: SaleType.QUOTATION, // Only quotations
        deleted_at: null,
      };

      if (search) {
        where.OR = [
          { sale_number: { contains: search, mode: 'insensitive' } },
          { customer_name: { contains: search, mode: 'insensitive' } },
          { customer_phone: { contains: search, mode: 'insensitive' } },
          { customer_email: { contains: search, mode: 'insensitive' } },
        ];
      }

      if (branch_id) {
        where.branch_id = branch_id;
      }

      if (date_from || date_to) {
        where.sale_date = {};
        if (date_from) {
          where.sale_date.gte = new Date(date_from);
        }
        if (date_to) {
          where.sale_date.lte = new Date(date_to);
        }
      }

      // Filter by conversion status using unified 'source' field
      if (source === 'converted') {
        where.converted_to_sale_id = { not: null };
      } else if (source === 'pending') {
        where.converted_to_sale_id = null;
      }

      const [quotations, total] = await Promise.all([
        this.prisma.sale.findMany({
          where,
          skip,
          take: limit,
          orderBy: [{ [sort_by]: sort_order }, { id: sort_order }],
          include: {
            customer: true,
            branch: true,
            user: { select: { id: true, name: true } },
            served_by: { select: { id: true, name: true } },
            promotion: {
              select: {
                id: true,
                name: true,
                scope: true,
                discount_type: true,
                discount_value: true,
              },
            },
            items: {
              include: {
                variant: {
                  include: {
                    product: true,
                    sale_unit: true,
                  },
                },
              },
            },
          },
        }),
        this.prisma.sale.count({ where }),
      ]);

      const totalPages = Math.ceil(total / limit);

      // Calculate summary stats
      const summary = await this.calculateSummaryStats(where);

      const quotationsWithPromotions = await Promise.all(
        quotations.map((quotation) =>
          this.attachAppliedPromotions(quotation, consumerId),
        ),
      );

      return {
        data: quotationsWithPromotions,
        meta: {
          total,
          page,
          limit,
          total_pages: totalPages,
        },
        summary,
      };
    } catch (error) {
      if (isClientError(error)) {
        throw error;
      }
      this.logger.error(
        `Error finding all quotations for consumer ${consumerId}`,
        errorStack(error),
      );
      throw new HttpException(
        'Error finding all quotations',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  async findOneQuotation(id: number, consumerId: number) {
    try {
      const quotation = await this.prisma.sale.findFirst({
        where: {
          id,
          consumer_id: consumerId,
          sale_type: SaleType.QUOTATION,
          deleted_at: null,
        },
        include: {
          customer: true,
          consumer: true, // Include consumer data directly
          branch: true,
          served_by: { select: { id: true, name: true } },
          promotion: {
            select: {
              id: true,
              name: true,
              scope: true,
              discount_type: true,
              discount_value: true,
            },
          },
          user: { select: { id: true, name: true } },
          items: {
            include: {
              variant: {
                include: {
                  product: true,
                  sale_unit: true,
                },
              },
            },
          },
        },
      });

      if (!quotation) {
        throw new NotFoundException('Quotation not found');
      }

      return await this.attachAppliedPromotions(quotation, consumerId);
    } catch (error) {
      if (isClientError(error)) {
        throw error;
      }
      this.logger.error(
        `Error finding quotation ${id} for consumer ${consumerId}`,
        errorStack(error),
      );
      throw new HttpException(
        'Error finding quotation',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  async convertQuotationToSale(
    quotationId: number,
    consumerId: number,
    userId: number,
  ) {
    try {
      const quotation: any = await this.findOneQuotation(
        quotationId,
        consumerId,
      );

      if (!quotation) {
        throw new NotFoundException('Quotation not found');
      }

      if (quotation.converted_to_sale_id) {
        throw new BadRequestException(
          `Quotation has already been converted to sale #${quotation.converted_to_sale_id}`,
        );
      }

      // Validate stock availability for all items
      const validationResults = await Promise.all(
        quotation.items.map(async (item: any) => {
          const variant = await this.prisma.productVariant.findFirst({
            where: {
              id: item.variant_id,
              product: { consumer_id: consumerId },
            },
            include: {
              inventory_items: {
                where: { branch_id: quotation.branch_id },
              },
            },
          });

          if (!variant) {
            throw new BadRequestException(
              `Product variant ${item.variant_id} not found`,
            );
          }

          const candidates = sellableBatchesFifo(variant.inventory_items);
          const totalFree = candidates.reduce(
            (sum, batch) =>
              sum + asQty(batch.quantity) - asQty(batch.reserved_quantity),
            0,
          );
          const allocations = allocateFifo(candidates, item.quantity);
          if (!allocations) {
            throw new BadRequestException(
              `Insufficient stock for variant ${item.variant_id}. Available: ${totalFree}, Requested: ${item.quantity}`,
            );
          }
          const selectedBatch = allocations[0].batch;

          return { ...item, selectedBatch, allocations };
        }),
      );

      // Create the sale in a transaction
      const result = await this.prisma.$transaction(async (tx) => {
        await lockDocumentNumbering(tx, 'sale', consumerId);
        const saleNumber = await this.generateSaleNumber(consumerId, tx);

        const sale = await tx.sale.create({
          data: {
            sale_number: saleNumber,
            consumer_id: consumerId,
            customer_id: quotation.customer_id,
            customer_name: quotation.customer_name,
            customer_phone: quotation.customer_phone,
            customer_email: quotation.customer_email,
            promotion_id: quotation.promotion_id,
            branch_id: quotation.branch_id,
            user_id: userId,
            served_by_id: quotation.served_by_id,
            sale_type: SaleType.SALE,
            price_type: quotation.price_type,
            subtotal: quotation.subtotal,
            discount_amount: quotation.discount_amount,
            promotion_discount: quotation.promotion_discount || 0,
            shipping_cost: quotation.shipping_cost,
            tax_amount: quotation.tax_amount,
            total_amount: quotation.total_amount,
            payment_status: PaymentStatus.DUE,
            received_amount: 0,
            notes: quotation.notes,
          },
        });

        // Create sale items and update inventory with audit logs
        for (const item of validationResults) {
          const saleItem = await tx.saleItem.create({
            data: {
              sale_id: sale.id,
              variant_id: item.variant_id,
              batch_id: item.selectedBatch.id,
              quantity: item.quantity,
              unit_price: item.unit_price,
              sold_unit_price: item.sold_unit_price ?? null,
              average_discount_amount: item.average_discount_amount || 0,
              special_discount_amount: item.special_discount_amount || 0,
              promotion_discount_amount: item.promotion_discount_amount || 0,
              applied_promotion_id: item.applied_promotion_id || null,
              tax_amount: item.tax_amount || 0,
              line_total: item.line_total,
            },
          });

          for (const { batch, quantity } of item.allocations) {
            await tx.saleItemBatch.create({
              data: { sale_item_id: saleItem.id, batch_id: batch.id, quantity },
            });

            // Atomic check-and-update (the availability check ran outside
            // this transaction)
            const updatedBatch = await takeAvailableStock(
              tx,
              batch.id,
              quantity,
            );
            if (!updatedBatch) {
              throw new BadRequestException(
                `Insufficient stock for variant ${item.variant_id}. Stock changed while the sale was being saved; please try again.`,
              );
            }

            await tx.inventoryAuditLog.create({
              data: {
                consumer_id: consumerId,
                branch_id: quotation.branch_id,
                variant_id: item.variant_id,
                batch_id: batch.id,
                inventoryBatchId: batch.id,
                event_type: 'SALE_OUT',
                quantity_delta: -quantity,
                quantity_after: updatedBatch.quantity,
                reference_id: saleItem.id,
                reference_type: 'sale_items',
                notes: `Sale #${saleNumber} (converted from quotation #${quotation.sale_number})`,
                created_by_user_id: userId,
              },
            });
          }
        }

        // Mark quotation as converted, only if no concurrent request already did
        const marked = await tx.sale.updateMany({
          where: { id: quotationId, converted_to_sale_id: null },
          data: {
            converted_to_sale_id: sale.id,
            converted_at: new Date(),
          },
        });
        if (marked.count !== 1) {
          throw new BadRequestException(
            'Quotation has already been converted to a sale',
          );
        }

        await this.recordSaleCreated(tx, sale);

        return sale;
      });

      if (result.promotion_id) {
        await this.promotionsService.closePromotionIfExhausted(
          result.promotion_id,
          consumerId,
        );
      }

      return result;
    } catch (error) {
      if (isClientError(error)) {
        throw error;
      }

      this.logger.error(
        `Error converting quotation ${quotationId} to sale for consumer ${consumerId} and user ${userId}`,
        errorStack(error),
      );
      throw new HttpException(
        'Error converting quotation to sale',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }
  // === VARIANT SALES STATS METHODS ===

  async getVariantSalesStats(
    consumerId: number,
    startDate: string,
    endDate: string,
    branchId?: number,
    page = 1,
    limit = 20,
  ) {
    try {
      const start = this.parseLocalDateStart(startDate);
      const end = this.parseLocalDateEnd(endDate);
      const skip = (page - 1) * limit;

      const total = await this.prisma.productVariant.count({
        where: { product: { consumer_id: consumerId } },
      });

      if (!total) {
        return {
          data: [],
          meta: { total: 0, page, limit, total_pages: 0 },
        };
      }

      type VariantStatsRow = {
        variant_id: number | bigint;
        product_name: string;
        variant_name: string;
        sku: string | null;
        total_qty: number | bigint;
        total_sales: number | bigint;
        total_amount: string | number;
        returned_qty: number | bigint;
        returned_amount: string | number;
      };

      const branchFilter = branchId
        ? Prisma.sql`AND s.branch_id = ${branchId}`
        : Prisma.empty;

      const returnBranchFilter = branchId
        ? Prisma.sql`AND r.branch_id = ${branchId}`
        : Prisma.empty;

      // Sold and returned are each pre-aggregated to one row per variant before
      // being joined — joining both detail tables at once would fan out and
      // multiply the sold quantities by the number of return rows.
      const rows = await this.prisma.$queryRaw<VariantStatsRow[]>`
        SELECT
          pv.id          AS variant_id,
          p.name         AS product_name,
          pv.name        AS variant_name,
          pv.sku         AS sku,
          COALESCE(sold.total_qty, 0)        AS total_qty,
          COALESCE(sold.total_sales, 0)      AS total_sales,
          COALESCE(sold.total_amount, 0)     AS total_amount,
          COALESCE(ret.returned_qty, 0)      AS returned_qty,
          COALESCE(ret.returned_amount, 0)   AS returned_amount
        FROM product_variants pv
        JOIN products p ON pv.product_id = p.id
        LEFT JOIN (
          SELECT
            si.variant_id                 AS variant_id,
            SUM(si.quantity)              AS total_qty,
            COUNT(DISTINCT si.sale_id)    AS total_sales,
            -- line_total is already net of the line's discounts (the POS sends it
            -- after discounts), exactly as the EOD report and dashboard use it
            SUM(si.line_total)            AS total_amount
          FROM sale_items si
          JOIN (
            SELECT s.id AS sale_id
            FROM sales s
            WHERE s.consumer_id = ${consumerId}
              AND s.sale_type = ${SaleType.SALE}
              AND s.deleted_at IS NULL
              AND s.payment_status <> ${PaymentStatus.CANCELLED}
              AND s.stock_mode = 'LEGACY_DEDUCTED'
              AND s.sale_date >= ${start}
              AND s.sale_date <= ${end}
              ${branchFilter}
            UNION ALL
            -- online orders of the Online Store: once for each spell confirmed in the period (D-091)
            SELECT s.id
            FROM sale_revenue_periods rp
            JOIN sales s ON s.id = rp.sale_id
            WHERE s.consumer_id = ${consumerId}
              AND s.sale_type = ${SaleType.SALE}
              AND s.deleted_at IS NULL
              AND s.payment_status <> ${PaymentStatus.CANCELLED}
              AND rp.confirmed_at >= ${start}
              AND rp.confirmed_at <= ${end}
              ${branchFilter}
          ) counted ON counted.sale_id = si.sale_id
          GROUP BY si.variant_id
        ) sold ON sold.variant_id = pv.id
        LEFT JOIN (
          SELECT
            back.variant_id      AS variant_id,
            SUM(back.quantity)   AS returned_qty,
            SUM(back.amount)     AS returned_amount
          FROM (
            -- return_items carry no money, so the refunded value is the
            -- returned share of the original (already net) line
            SELECT
              ri.variant_id,
              ri.quantity,
              si.line_total * ri.quantity / NULLIF(si.quantity, 0) AS amount
            FROM return_items ri
            JOIN returns r ON ri.return_id = r.id
            JOIN sale_items si ON ri.sale_item_id = si.id
            WHERE r.consumer_id = ${consumerId}
              AND r.return_date >= ${start}
              AND r.return_date <= ${end}
              ${returnBranchFilter}
            UNION ALL
            -- online orders cancelled in the period come off like returns (D-091)
            SELECT si.variant_id, si.quantity, si.line_total
            FROM sale_revenue_periods rp
            JOIN sales s ON s.id = rp.sale_id
            JOIN sale_items si ON si.sale_id = s.id
            WHERE s.consumer_id = ${consumerId}
              AND s.sale_type = ${SaleType.SALE}
              AND s.deleted_at IS NULL
              AND s.payment_status <> ${PaymentStatus.CANCELLED}
              AND rp.reversed_at >= ${start}
              AND rp.reversed_at <= ${end}
              ${branchFilter}
          ) back
          GROUP BY back.variant_id
        ) ret ON ret.variant_id = pv.id
        WHERE p.consumer_id = ${consumerId}
        ORDER BY
          (COALESCE(sold.total_amount, 0) - COALESCE(ret.returned_amount, 0)) DESC,
          total_sales DESC, product_name ASC, variant_name ASC, pv.id ASC
        LIMIT ${limit} OFFSET ${skip}
      `;

      const data = rows.map((row) => {
        const totalAmount = Number(row.total_amount);
        const returnedAmount = Number(row.returned_amount);

        return {
          variant_id: Number(row.variant_id),
          product_name: row.product_name,
          variant_name: row.variant_name,
          sku: row.sku ?? null,
          total_qty: Number(row.total_qty),
          total_sales: Number(row.total_sales),
          total_amount: totalAmount,
          returned_qty: Number(row.returned_qty),
          returned_amount: returnedAmount,
          net_amount: totalAmount - returnedAmount,
        };
      });

      return {
        data,
        meta: {
          total,
          page,
          limit,
          total_pages: Math.ceil(total / limit),
        },
      };
    } catch (error) {
      if (isClientError(error)) {
        throw error;
      }
      this.logger.error(
        `Error fetching variant sales stats for consumer ${consumerId}`,
        errorStack(error),
      );
      throw new HttpException(
        'Error fetching variant sales stats',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  async getVariantSalesDetail(
    consumerId: number,
    variantId: number,
    startDate: string,
    endDate: string,
    branchId?: number,
    page = 1,
    limit = 20,
  ) {
    try {
      const start = this.parseLocalDateStart(startDate);
      const end = this.parseLocalDateEnd(endDate);

      const variant = await this.prisma.productVariant.findFirst({
        where: { id: variantId },
        select: {
          id: true,
          name: true,
          product: { select: { id: true, name: true, consumer_id: true } },
        },
      });

      if (!variant || variant.product.consumer_id !== consumerId) {
        throw new NotFoundException('Product variant not found');
      }

      const period = { gte: start, lte: end };
      const where: any = {
        variant_id: variantId,
        sale: {
          consumer_id: consumerId,
          sale_type: SaleType.SALE,
          deleted_at: null,
          payment_status: { not: PaymentStatus.CANCELLED },
          // Online orders by confirmation; one taken off again shows its lines as given back (D-091)
          AND: [everCountedIn(period)],
        },
      };
      // The day a listed sale counted: its confirmation for an online order of the Online Store
      const countedFields = {
        sale_date: true,
        stock_mode: true,
        confirmed_at: true,
        revenue_periods: {
          where: { confirmed_at: period },
          orderBy: { id: 'asc' as const },
          select: { confirmed_at: true },
          take: 1,
        },
      };
      const countedOn = (sale: {
        sale_date: Date;
        revenue_periods?: { confirmed_at: Date }[];
      }) => sale.revenue_periods?.[0]?.confirmed_at ?? sale.sale_date;

      if (branchId) {
        where.sale.branch_id = branchId;
      }

      const skip = (page - 1) * limit;

      const [items, total, totals] = await Promise.all([
        this.prisma.saleItem.findMany({
          where,
          skip,
          take: limit,
          orderBy: [{ sale: { sale_date: 'desc' } }, { id: 'desc' }],
          select: {
            id: true,
            quantity: true,
            line_total: true,
            average_discount_amount: true,
            special_discount_amount: true,
            promotion_discount_amount: true,
            sale: {
              select: {
                ...countedFields,
                id: true,
                sale_number: true,
                payment_status: true,
                customer_name: true,
                customer: { select: { id: true, name: true } },
                branch: { select: { id: true, name: true } },
              },
            },
          },
        }),
        this.prisma.saleItem.count({ where }),
        this.prisma.saleItem.aggregate({
          where,
          _sum: {
            quantity: true,
            line_total: true,
            average_discount_amount: true,
            special_discount_amount: true,
            promotion_discount_amount: true,
          },
          _count: { sale_id: true },
        }),
      ]);

      // Build daily chart data
      const allItems = await this.prisma.saleItem.findMany({
        where,
        select: {
          id: true,
          quantity: true,
          line_total: true,
          average_discount_amount: true,
          special_discount_amount: true,
          promotion_discount_amount: true,
          sale_id: true,
          sale: { select: countedFields },
        },
        orderBy: [{ sale: { sale_date: 'asc' } }, { id: 'asc' }],
      });

      const dailyMap = new Map<
        string,
        { date: string; total_amount: number; qty: number }
      >();
      for (const item of allItems) {
        const dateStr = toLocalDateString(countedOn(item.sale));
        // line_total is already net of the line's discounts
        const netLineTotal = Number(item.line_total);
        const existing = dailyMap.get(dateStr);
        if (existing) {
          existing.qty += Number(item.quantity);
          existing.total_amount += netLineTotal;
        } else {
          dailyMap.set(dateStr, {
            date: dateStr,
            qty: Number(item.quantity),
            total_amount: netLineTotal,
          });
        }
      }

      const totalQty = Number(totals._sum.quantity ?? 0);
      const totalAmount = Number(totals._sum.line_total ?? 0);
      const salesCount = new Set(allItems.map((item) => item.sale_id)).size;

      // Returns booked against these exact sale lines, so a variant that was
      // sold and handed straight back does not read as a strong seller.
      const returnedRows = await this.prisma.returnItem.groupBy({
        by: ['sale_item_id'],
        where: { sale_item: where },
        _sum: { quantity: true },
      });

      const returnedBySaleItem = new Map(
        returnedRows.map((row) => [row.sale_item_id, row._sum.quantity ?? 0]),
      );
      // A cancelled online order gave all of its units back (it can have no returns of its own)
      for (const item of allItems) {
        if (isUncounted(item.sale)) {
          returnedBySaleItem.set(item.id, Number(item.quantity));
        }
      }

      const returnedLines = await this.prisma.saleItem.findMany({
        where: { ...where, id: { in: Array.from(returnedBySaleItem.keys()) } },
        select: {
          id: true,
          quantity: true,
          line_total: true,
          average_discount_amount: true,
          special_discount_amount: true,
          promotion_discount_amount: true,
        },
      });

      let returnedQty = 0;
      let returnedAmount = 0;
      for (const line of returnedLines) {
        const qty = asQty(returnedBySaleItem.get(line.id));
        const originalQty = Number(line.quantity) || 0;
        const netLine = Number(line.line_total);

        returnedQty += qty;
        returnedAmount += originalQty > 0 ? (netLine * qty) / originalQty : 0;
      }

      return {
        variant: {
          id: variant.id,
          name: variant.name,
          product_name: variant.product.name,
        },
        summary: {
          total_qty: totalQty,
          total_sales: salesCount,
          total_amount: totalAmount,
          avg_qty: salesCount > 0 ? totalQty / salesCount : 0,
          avg_amount: salesCount > 0 ? totalAmount / salesCount : 0,
          returned_qty: returnedQty,
          returned_amount: returnedAmount,
          net_qty: totalQty - returnedQty,
          net_amount: totalAmount - returnedAmount,
        },
        chart_data: Array.from(dailyMap.values()).sort((a, b) =>
          a.date.localeCompare(b.date),
        ),
        data: items.map((item) => ({
          id: item.id,
          sale_id: item.sale.id,
          sale_number: item.sale.sale_number,
          sale_date: countedOn(item.sale),
          customer_name:
            item.sale.customer?.name ?? item.sale.customer_name ?? null,
          branch_name: item.sale.branch?.name ?? null,
          qty: Number(item.quantity),
          returned_qty: returnedBySaleItem.get(item.id) ?? 0,
          line_total: Number(item.line_total),
          payment_status: item.sale.payment_status,
        })),
        meta: {
          total,
          page,
          limit,
          total_pages: Math.ceil(total / limit),
        },
      };
    } catch (error) {
      if (isClientError(error)) {
        throw error;
      }
      this.logger.error(
        `Error fetching variant sales detail for variant ${variantId} and consumer ${consumerId}`,
        errorStack(error),
      );
      throw new HttpException(
        'Error fetching variant sales detail',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  // === USER SALES STATS METHODS ===

  async getUsersSalesStats(
    consumerId: number,
    startDate: string,
    endDate: string,
    branchId?: number,
  ) {
    // const start = new Date(startDate);
    // const end = new Date(endDate);
    // end.setHours(23, 59, 59, 999);
    const start = this.parseLocalDateStart(startDate);
    const end = this.parseLocalDateEnd(endDate);

    const period = { gte: start, lte: end };
    const base: any = {
      consumer_id: consumerId,
      sale_type: SaleType.SALE,
      deleted_at: null,
      served_by_id: { not: null },
      payment_status: { not: PaymentStatus.CANCELLED },
    };

    if (branchId) {
      base.branch_id = branchId;
    }

    const savedGroups = await this.prisma.sale.groupBy({
      by: ['served_by_id'],
      where: countedWhenSavedIn(base, period),
      _sum: {
        total_amount: true,
      },
      _count: {
        id: true,
      },
      orderBy: [{ _sum: { total_amount: 'desc' } }, { served_by_id: 'asc' }],
    });

    // Online orders: added when confirmed, taken off when cancelled (D-091)
    const orders = await orderMovement(this.prisma, base, period, {
      served_by_id: true,
      total_amount: true,
    });
    const byUser = new Map<
      number,
      { total: number; count: number; cancelled: number }
    >();
    const entry = (userId: number) => {
      const found = byUser.get(userId) ?? { total: 0, count: 0, cancelled: 0 };
      byUser.set(userId, found);
      return found;
    };
    for (const group of savedGroups) {
      const row = entry(group.served_by_id as number);
      row.total += Number(group._sum.total_amount ?? 0);
      row.count += group._count.id;
    }
    for (const { sale } of orders.confirmed) {
      const row = entry(sale.served_by_id as number);
      row.total += Number(sale.total_amount);
      row.count += 1;
    }
    for (const { sale } of orders.cancelled) {
      entry(sale.served_by_id as number).cancelled += Number(sale.total_amount);
    }

    if (!byUser.size) return [];

    const userIds = [...byUser.keys()];

    const users = await this.prisma.user.findMany({
      where: {
        id: { in: userIds },
        consumer_id: consumerId,
      },
      select: {
        id: true,
        name: true,
        email: true,
      },
    });

    const userMap = new Map(users.map((u) => [u.id, u]));

    // Refunds are attributed to whoever served the original sale, over the same
    // period as the sales themselves — otherwise a salesperson keeps credit for
    // revenue the business gave back.
    const refundRows = await this.prisma.return.findMany({
      where: {
        consumer_id: consumerId,
        original_sale: { ...base, AND: [everCountedIn(period)] },
      },
      select: {
        total_refund: true,
        original_sale: { select: { served_by_id: true } },
      },
    });

    const refundsByUser = new Map<number, { amount: number; count: number }>();
    for (const row of refundRows) {
      const userId = row.original_sale?.served_by_id;
      if (!userId) continue;

      const existing = refundsByUser.get(userId) ?? { amount: 0, count: 0 };
      refundsByUser.set(userId, {
        amount: existing.amount + Number(row.total_refund),
        count: existing.count + 1,
      });
    }

    // Biggest seller first, then by id, as the grouped query orders them
    const ranked = [...byUser.entries()].sort(
      ([a, first], [b, second]) => second.total - first.total || a - b,
    );

    return ranked.map(([userId, sold]) => {
      const totalSales = sold.total;
      const refunds = refundsByUser.get(userId) ?? { amount: 0, count: 0 };

      return {
        id: userId,
        name: userMap.get(userId)?.name ?? 'Unknown',
        email: userMap.get(userId)?.email ?? null,
        totalSales,
        salesCount: sold.count,
        totalRefunds: refunds.amount,
        returnsCount: refunds.count,
        totalCancelled: sold.cancelled,
        netSales: totalSales - refunds.amount - sold.cancelled,
      };
    });
  }

  async getUserSalesDetail(
    consumerId: number,
    servedById: number,
    startDate: string,
    endDate: string,
    branchId?: number,
    page = 1,
    limit = 20,
  ) {
    // const start = new Date(startDate);
    // const end = new Date(endDate);
    // end.setHours(23, 59, 59, 999);
    const start = this.parseLocalDateStart(startDate);
    const end = this.parseLocalDateEnd(endDate);
    const period = { gte: start, lte: end };
    const base: any = {
      consumer_id: consumerId,
      sale_type: SaleType.SALE,
      deleted_at: null,
      served_by_id: servedById,
      payment_status: { not: PaymentStatus.CANCELLED },
    };

    if (branchId) {
      base.branch_id = branchId;
    }
    const where = { ...base, AND: [everCountedIn(period)] };

    const servedByUser = await this.prisma.user.findFirst({
      where: { id: servedById, consumer_id: consumerId },
      select: { id: true, name: true, email: true },
    });

    if (!servedByUser) {
      throw new NotFoundException('User not found');
    }

    const skip = (page - 1) * limit;

    const [sales, total, totals] = await Promise.all([
      this.prisma.sale.findMany({
        where,
        skip,
        take: limit,
        orderBy: [{ sale_date: 'desc' }, { id: 'desc' }],
        select: {
          id: true,
          sale_number: true,
          sale_date: true,
          total_amount: true,
          payment_status: true,
          stock_mode: true,
          confirmed_at: true,
          customer_name: true,
          customer: {
            select: {
              id: true,
              name: true,
            },
          },
          branch: {
            select: {
              id: true,
              name: true,
            },
          },
        },
      }),

      this.prisma.sale.count({ where }),

      this.prisma.sale.aggregate({
        where: countedWhenSavedIn(base, period),
        _sum: {
          total_amount: true,
        },
      }),
    ]);
    const orders = await orderTotals(this.prisma, base, period);

    // Refunds booked against this salesperson's sales in the same period, plus
    // a per-row refund so an individual line explains itself.
    const refunds = await this.prisma.return.findMany({
      where: { consumer_id: consumerId, original_sale: where },
      select: { total_refund: true, original_sale_id: true },
    });

    const refundBySaleId = new Map<number, number>();
    let totalRefund = 0;
    for (const refund of refunds) {
      const amount = Number(refund.total_refund);
      totalRefund += amount;
      refundBySaleId.set(
        refund.original_sale_id,
        (refundBySaleId.get(refund.original_sale_id) ?? 0) + amount,
      );
    }

    const totalAmount = Number(totals._sum.total_amount ?? 0) + orders.total;

    return {
      user: servedByUser,
      data: sales.map(({ stock_mode, confirmed_at, ...sale }) => {
        const refunded = refundBySaleId.get(sale.id) ?? 0;
        // A cancelled online order stays listed on the day it counted, worth nothing
        const cancelled = isUncounted({ stock_mode, confirmed_at });
        return {
          ...sale,
          cancelled,
          total_refund: refunded,
          net_amount: cancelled ? 0 : Number(sale.total_amount) - refunded,
        };
      }),
      meta: {
        total,
        total_amount: totalAmount,
        total_refund: totalRefund,
        total_cancelled: orders.cancelledTotal,
        net_amount: totalAmount - totalRefund - orders.cancelledTotal,
        page,
        limit,
        total_pages: Math.ceil(total / limit),
      },
    };
  }

  // date helper
  private parseLocalDateStart(dateStr: string): Date {
    const [year, month, day] = dateStr.split('-').map(Number);
    const date = new Date(year, month - 1, day, 0, 0, 0, 0);

    if (Number.isNaN(date.getTime())) {
      throw new BadRequestException(`Invalid date: ${dateStr}`);
    }

    return date;
  }

  private parseLocalDateEnd(dateStr: string): Date {
    const [year, month, day] = dateStr.split('-').map(Number);
    const date = new Date(year, month - 1, day, 23, 59, 59, 999);

    if (Number.isNaN(date.getTime())) {
      throw new BadRequestException(`Invalid date: ${dateStr}`);
    }

    return date;
  }
  // ========== ONLINE ORDER METHODS ==========

  /**
   * `access.web` false leaves out the orders placed on the website (a person without "View web orders", D-110); the online orders
   * staff entered by hand stay in the list. Omitted = everything, as before.
   */
  async findAllOnlineOrders(
    filters: any,
    consumerId: number,
    access: { web: boolean } = { web: true },
  ) {
    try {
      const {
        page = 1,
        limit = 20,
        search,
        branch_id,
        status,
        delivery_partner_id,
        settlement,
        date_from,
        date_to,
        sort_by = 'created_at',
        sort_order = 'desc',
      } = filters;

      // Query-string values arrive as text; Prisma wants real numbers
      const pageNumber = Math.max(1, Number(page) || 1);
      const limitNumber = Math.min(100, Math.max(1, Number(limit) || 20));
      const skip = (pageNumber - 1) * limitNumber;

      const where: any = {
        consumer_id: consumerId,
        sale_type: SaleType.SALE,
        is_online_order: true,
        deleted_at: null,
      };
      if (!access.web) where.AND = [WITHOUT_WEB_ORDERS];

      if (search) {
        where.OR = [
          { sale_number: { contains: search, mode: 'insensitive' } },
          { customer_name: { contains: search, mode: 'insensitive' } },
          { customer_phone: { contains: search, mode: 'insensitive' } },
          { customer_email: { contains: search, mode: 'insensitive' } },
        ];
      }

      if (branch_id) {
        where.branch_id = Number(branch_id);
      }

      if (status) {
        where.online_order_status = status;
      }

      const partnerFilter = Number(delivery_partner_id);
      if (Number.isInteger(partnerFilter) && partnerFilter > 0) {
        where.delivery_partner_id = partnerFilter;
      }

      // Settled = included in a payout; unsettled = finished, owing, no payout yet
      if (settlement === 'settled') {
        where.partner_settlement_id = { not: null };
      } else if (settlement === 'unsettled') {
        Object.assign(
          where,
          unsettledOrderWhere(
            consumerId,
            where.delivery_partner_id as number | undefined,
          ),
        );
      }

      if (date_from || date_to) {
        where.sale_date = {};
        if (date_from) {
          where.sale_date.gte = new Date(date_from);
        }
        if (date_to) {
          where.sale_date.lte = new Date(date_to);
        }
      }

      const [orders, total] = await Promise.all([
        this.prisma.sale.findMany({
          where,
          skip,
          take: limitNumber,
          orderBy: [{ [sort_by]: sort_order }, { id: sort_order }],
          include: {
            customer: true,
            branch: true,
            user: { select: { id: true, name: true } },
            served_by: { select: { id: true, name: true } },
            online_order_meta: { select: ONLINE_META_SELECT },
            // Only whether a claimed online payment was never confirmed (D-102)
            payment_attempts: {
              where: UNCONFIRMED_ATTEMPT,
              select: { id: true },
              take: 1,
            },
            payments: true,
            items: {
              include: {
                variant: {
                  include: {
                    product: true,
                    sale_unit: true,
                  },
                },
              },
            },
          },
        }),
        this.prisma.sale.count({ where }),
      ]);

      const totalPages = Math.ceil(total / limitNumber);

      // Calculate summary stats by status
      const statusCounts = await this.prisma.sale.groupBy({
        by: ['online_order_status'],
        where: {
          consumer_id: consumerId,
          is_online_order: true,
          deleted_at: null,
        },
        _count: true,
        _sum: { total_amount: true },
      });

      const summary = statusCounts.reduce(
        (acc, item) => {
          const status = item.online_order_status || 'PENDING';
          acc[status.toLowerCase()] = {
            count: item._count,
            total: Number(item._sum.total_amount) || 0,
          };
          return acc;
        },
        {} as Record<string, { count: number; total: number }>,
      );

      return {
        data: orders.map(({ payment_attempts, ...order }) => ({
          ...order,
          payment_unconfirmed:
            order.payment_status !== 'paid' &&
            (payment_attempts?.length ?? 0) > 0,
        })),
        meta: {
          total,
          page: pageNumber,
          limit: limitNumber,
          total_pages: totalPages,
        },
        summary,
      };
    } catch (error) {
      if (isClientError(error)) {
        throw error;
      }
      this.logger.error(
        `Error fetching online orders for consumer ${consumerId}`,
        errorStack(error),
      );
      throw new HttpException(
        'Error fetching online orders',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  async updateOnlineOrderStatus(
    id: number,
    dto: UpdateOnlineOrderStatusDto,
    consumerId: number,
    userId: number | null = null,
    /** false = the caller lacks "Manage web orders" (D-110): an order placed on the website is refused, a hand-entered online order is not */
    canManageWeb = true,
    /** Wraps the update in the same transaction (D-120: the cancel choice, refund record and points); `apply` runs the update */
    wrap?: (
      tx: Prisma.TransactionClient,
      apply: () => Promise<unknown>,
    ) => Promise<unknown>,
  ) {
    try {
      if (!canManageWeb) {
        const web = await this.prisma.onlineOrderMeta.findFirst({
          where: { sale_id: id, consumer_id: consumerId, source: 'WEB' },
          select: { id: true },
        });
        if (web) throw new ForbiddenException(WEB_ORDER_MANAGE_DENIED);
      }
      await this.prisma.$transaction((tx) => {
        const apply = () =>
          applyOnlineOrderUpdate(tx, id, consumerId, userId, dto, this.outbox);
        return wrap ? wrap(tx, apply) : apply();
      });

      return await this.prisma.sale.findUniqueOrThrow({
        where: { id },
        include: {
          customer: true,
          branch: true,
          user: { select: { id: true, name: true } },
          served_by: { select: { id: true, name: true } },
          online_order_meta: { select: ONLINE_META_SELECT },
          payments: true,
          items: {
            include: {
              variant: {
                include: {
                  product: true,
                  sale_unit: true,
                },
              },
            },
          },
        },
      });
    } catch (error) {
      if (isClientError(error)) throw error;
      this.logger.error(
        `Error updating online order status for consumer ${consumerId} and order ${id}`,
        errorStack(error),
      );
      throw new HttpException(
        'Error updating online order status',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  async getOnlineOrderStats(
    consumerId: number,
    branchId?: number,
    access: { web: boolean } = { web: true },
  ) {
    try {
      const baseWhere: any = {
        consumer_id: consumerId,
        is_online_order: true,
        sale_type: 'sale',
        deleted_at: null,
      };
      if (!access.web) baseWhere.AND = [WITHOUT_WEB_ORDERS];

      if (branchId) {
        baseWhere.branch_id = branchId;
      }

      // Get counts by status
      const statusCounts = await this.prisma.sale.groupBy({
        by: ['online_order_status'],
        where: baseWhere,
        _count: true,
        _sum: { total_amount: true },
      });

      const stats = statusCounts.reduce(
        (acc, item) => {
          const status = item.online_order_status || 'PENDING';
          acc[status.toLowerCase()] = {
            count: item._count,
            total: Number(item._sum.total_amount) || 0,
          };
          return acc;
        },
        {} as Record<string, { count: number; total: number }>,
      );

      // Get today's online orders
      const now = new Date();
      const todayStart = new Date(
        now.getFullYear(),
        now.getMonth(),
        now.getDate(),
      );

      const todayStats = await this.prisma.sale.aggregate({
        where: countedWhenSavedIn(baseWhere, { gte: todayStart }),
        _count: true,
        _sum: { total_amount: true },
      });
      const todayOrders = await orderTotals(this.prisma, baseWhere, {
        gte: todayStart,
      });

      // by_status stays gross: those buckets describe where orders sit in the
      // pipeline, not revenue. Today's money figure does net out refunds.
      const todayRefunds = await this.prisma.return.aggregate({
        where: {
          consumer_id: consumerId,
          ...(branchId ? { branch_id: branchId } : {}),
          return_date: { gte: todayStart },
          original_sale: { is_online_order: true },
        },
        _sum: { total_refund: true },
      });

      const todayTotal =
        (Number(todayStats._sum.total_amount) || 0) + todayOrders.total;
      const todayRefund = Number(todayRefunds._sum.total_refund) || 0;

      return {
        by_status: stats,
        today: {
          count: (todayStats._count || 0) + todayOrders.count,
          total: todayTotal,
          refund: todayRefund,
          cancelled: todayOrders.cancelledTotal,
          net_total: todayTotal - todayRefund - todayOrders.cancelledTotal,
        },
      };
    } catch (error) {
      if (isClientError(error)) {
        throw error;
      }
      this.logger.error(
        `Error fetching online order stats for consumer ${consumerId} and branch ${branchId}`,
        errorStack(error),
      );
      throw new HttpException(
        'Error fetching online order stats',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  async getPendingDeliveries(consumerId: number, filters: any) {
    const page = Math.max(1, Number(filters.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(filters.limit) || 20));
    const where: any = {
      consumer_id: consumerId,
      is_delivery_later: true,
      deleted_at: null,
    };
    if (filters.status) where.delivery_status = filters.status;
    if (filters.branch_id) where.branch_id = Number(filters.branch_id);
    if (filters.search) {
      where.OR = [
        { sale_number: { contains: filters.search, mode: 'insensitive' } },
        { customer_name: { contains: filters.search, mode: 'insensitive' } },
        { customer_phone: { contains: filters.search } },
      ];
    }
    const [data, total] = await Promise.all([
      this.prisma.sale.findMany({
        where,
        include: {
          branch: true,
          customer: true,
          items: {
            include: {
              variant: { include: { product: true, sale_unit: true } },
              batch: true,
            },
          },
          payments: true,
        },
        orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.sale.count({ where }),
    ]);
    return {
      data,
      meta: { total, page, limit, total_pages: Math.ceil(total / limit) },
    };
  }

  async completePendingDelivery(
    id: number,
    consumerId: number,
    userId: number,
  ) {
    const sale = await this.prisma.sale.findFirst({
      where: {
        id,
        consumer_id: consumerId,
        is_delivery_later: true,
        delivery_status: 'PENDING',
        deleted_at: null,
      },
      include: { items: { include: { batch_allocations: true } } },
    });
    if (!sale) throw new NotFoundException('Pending delivery not found');

    await this.prisma.$transaction(async (tx) => {
      // Claim the transition first so a concurrent complete/cancel cannot also
      // move the reserved stock
      const claimed = await tx.sale.updateMany({
        where: { id, delivery_status: 'PENDING' },
        data: { delivery_status: 'DELIVERED', delivered_at: new Date() },
      });
      if (claimed.count !== 1) {
        throw new BadRequestException('Delivery is no longer pending.');
      }

      for (const item of sale.items) {
        for (const leg of stockLegs(item)) {
          const updated = await takeReservedStock(
            tx,
            leg.batch_id,
            leg.quantity,
          );
          if (!updated) {
            throw new BadRequestException(
              'Reserved inventory is no longer available for this delivery.',
            );
          }
          await tx.inventoryAuditLog.create({
            data: {
              consumer_id: consumerId,
              branch_id: sale.branch_id,
              variant_id: item.variant_id,
              batch_id: leg.batch_id,
              inventoryBatchId: leg.batch_id,
              event_type: 'SALE_OUT',
              quantity_delta: -leg.quantity,
              quantity_after: updated.quantity,
              reference_id: item.id,
              reference_type: 'sale_items',
              notes: `Delivery completed for sale #${sale.sale_number}`,
              created_by_user_id: userId,
            },
          });
        }
      }
    });
    return this.findOne(id, consumerId);
  }

  async cancelPendingDelivery(id: number, consumerId: number) {
    const sale = await this.prisma.sale.findFirst({
      where: {
        id,
        consumer_id: consumerId,
        is_delivery_later: true,
        delivery_status: 'PENDING',
        deleted_at: null,
      },
      include: { items: { include: { batch_allocations: true } } },
    });
    if (!sale) throw new NotFoundException('Pending delivery not found');
    await this.prisma.$transaction(async (tx) => {
      // Claim the transition first so the reservation is released only once
      const claimed = await tx.sale.updateMany({
        where: { id, delivery_status: 'PENDING' },
        data: { delivery_status: 'CANCELLED' },
      });
      if (claimed.count !== 1) {
        throw new BadRequestException('Delivery is no longer pending.');
      }

      for (const item of sale.items) {
        for (const leg of stockLegs(item)) {
          await tx.inventoryBatch.update({
            where: { id: leg.batch_id },
            data: { reserved_quantity: { decrement: leg.quantity } },
          });
        }
      }
    });
    return this.findOne(id, consumerId);
  }

  async getDailyTargetReport(
    consumerId: number,
    dailyTargetDto: DailyTargetReportDto,
  ): Promise<DailyTargetReportResponse> {
    // A plain date names a business day: `new Date('2026-03-10')` is UTC midnight, the day before west of Greenwich
    const { date } = dailyTargetDto;
    const reportDate = !date
      ? new Date()
      : /^\d{4}-\d{2}-\d{2}$/.test(date)
        ? this.parseLocalDateStart(date)
        : new Date(date);
    const startOfDay = new Date(reportDate);
    startOfDay.setHours(0, 0, 0, 0);
    const endOfDay = new Date(reportDate);
    endOfDay.setHours(23, 59, 59, 999);

    const branchId = dailyTargetDto.branch_id ?? undefined;
    const page = dailyTargetDto.page ?? 1;
    const limit = dailyTargetDto.limit ?? 20;
    const skip = (page - 1) * limit;

    // Resolve branch name if a branch was requested
    let branchName: string | undefined;
    if (branchId) {
      const branch = await this.prisma.branch.findUnique({
        where: { id: branchId },
        select: { name: true },
      });
      branchName = branch?.name;
    }

    // Variants with variant-level daily target
    const variantsWithTarget = await this.prisma.productVariant.findMany({
      where: {
        daily_sale_objective: { gt: 0 },
        product: {
          consumer_id: consumerId,
        },
        // Only show variants that have inventory in the selected branch
        ...(branchId
          ? { inventory_items: { some: { branch_id: branchId } } }
          : {}),
      },

      select: {
        id: true,
        name: true,
        sku: true,
        regular_price: true,
        daily_sale_objective: true,
        product: {
          select: { id: true, name: true },
        },
      },
    });
    // (pivot aggregation)
    // Collapse many SaleItem rows → one quantity-sum per variant_id
    // When branch is selected, only count sales from that branch
    const day = { gte: startOfDay, lte: endOfDay };
    const targetSales = {
      consumer_id: consumerId,
      sale_type: SaleType.SALE,
      deleted_at: null,
      ...(branchId ? { branch_id: branchId } : {}),
    };
    const soldGrouped = await this.prisma.saleItem.groupBy({
      by: ['variant_id'],
      where: { sale: countedWhenSavedIn(targetSales, day) },
      _sum: { quantity: true, line_total: true },
    });
    // Online orders confirmed today sold their units today; ones cancelled today hand them back (D-091)
    const orders = await orderMovement(this.prisma, targetSales, day, {
      items: {
        select: { variant_id: true, quantity: true, line_total: true },
      },
    });

    // Units handed back in the same period. A sale that was returned did not
    // move stock, so it cannot count towards the day's target.
    const returnedGrouped = await this.prisma.returnItem.groupBy({
      by: ['variant_id'],
      where: {
        return_record: {
          consumer_id: consumerId,
          return_date: { gte: startOfDay, lte: endOfDay },
          ...(branchId ? { branch_id: branchId } : {}),
        },
      },
      _sum: { quantity: true },
    });

    // PIVOT MERGE
    const actualMap = new Map<number, { qty: number; amount: number }>(
      soldGrouped.map((row) => [
        row.variant_id,
        {
          qty: asQty(row._sum.quantity),
          amount: Number(row._sum.line_total ?? 0),
        },
      ]),
    );

    const returnedMap = new Map<number, number>(
      returnedGrouped.map((row) => [row.variant_id, asQty(row._sum.quantity)]),
    );
    for (const { sale } of orders.confirmed) {
      for (const item of sale.items) {
        const actual = actualMap.get(item.variant_id) ?? { qty: 0, amount: 0 };
        actualMap.set(item.variant_id, {
          qty: actual.qty + asQty(item.quantity),
          amount: actual.amount + Number(item.line_total),
        });
      }
    }
    for (const { sale } of orders.cancelled) {
      for (const item of sale.items) {
        returnedMap.set(
          item.variant_id,
          (returnedMap.get(item.variant_id) ?? 0) + asQty(item.quantity),
        );
      }
    }

    const rows: DailyTargetRow[] = variantsWithTarget.map((variant) => {
      const daily_target = variant.daily_sale_objective ?? 0;

      const actual = actualMap.get(variant.id) ?? { qty: 0, amount: 0 };
      const gross_sold = actual.qty;
      const returned = returnedMap.get(variant.id) ?? 0;
      // Returns of older sales can outrun today's sales; a negative target
      // reading is noise, so the floor is zero.
      const actual_sold = Math.max(0, gross_sold - returned);

      const achievement_pct =
        daily_target > 0
          ? Math.round((actual_sold / daily_target) * 10000) / 100
          : 0;
      const remaining_gap = daily_target - actual_sold;
      const gap = remaining_gap > 0 ? remaining_gap : 0;
      return {
        product_id: variant.product.id,
        product_name: variant.product.name,
        variant_id: variant.id,
        variant_name: variant.name,
        sku: variant.sku ?? undefined,
        daily_target,
        gross_sold,
        returned,
        actual_sold,
        achievement_pct,
        gap,
      };
    });

    const total_target = rows.reduce((s, r) => s + r.daily_target, 0);
    const total_gross_sold = rows.reduce((s, r) => s + r.gross_sold, 0);
    const total_returned = rows.reduce((s, r) => s + r.returned, 0);
    const total_sold = rows.reduce((s, r) => s + r.actual_sold, 0);

    const overall_achievement_pct =
      total_target > 0
        ? Math.round((total_sold / total_target) * 10000) / 100
        : 0;

    // Filters narrow the table; the summary above always covers the whole day
    const search = dailyTargetDto.search?.trim().toLowerCase();
    const visibleRows = rows.filter((row) => {
      if (dailyTargetDto.target_status === 'achieved') {
        if (row.achievement_pct < 100) return false;
      } else if (dailyTargetDto.target_status === 'not_achieved') {
        if (row.achievement_pct >= 100) return false;
      }
      return (
        !search ||
        row.product_name.toLowerCase().includes(search) ||
        row.variant_name.toLowerCase().includes(search) ||
        (row.sku ?? '').toLowerCase().includes(search)
      );
    });
    const total = visibleRows.length;
    const paginatedRows = visibleRows.slice(skip, skip + limit);

    return {
      date: toLocalDateString(reportDate),
      branch_id: branchId,
      branch_name: branchName,
      rows: paginatedRows,
      meta: {
        total,
        page,
        limit,
        total_pages: Math.ceil(total / limit),
      },
      summary: {
        total_target,
        total_gross_sold,
        total_returned,
        total_sold,
        overall_achievement_pct,
        // targeted_amount,
        // total_amount,
        // average_amount,
      },
    };
  }
}
