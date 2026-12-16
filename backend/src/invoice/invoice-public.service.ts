import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { SalesService } from '../consumer/sales/services/sales.service';
import { SalesPdfService } from '../consumer/receipt-pdf/services/sales-pdf.service';
import { ReceiptPdfData } from '../consumer/receipt-pdf/interfaces/receipt-pdf-data.interface';
import { isPlausibleInvoiceToken } from './invoice-token';

/** The invoice a customer sees at `/i/<token>`; also the JSON of `GET /public/invoices/:token` that the storefront (Step 5) can use */
export interface PublicInvoice {
  shop: {
    name: string;
    logo_url: string;
    branch_name: string;
    address: string;
    phone: string;
    email: string;
    vat_registration_number: string;
  };
  invoice: {
    number: string;
    date: string;
    customer_name: string;
    currency_symbol: string;
    currency_position: 'before' | 'after';
    items: {
      name: string;
      variant: string;
      quantity: number;
      unit_price: number;
      discount: number;
      line_total: number;
      returned_quantity: number;
    }[];
    subtotal: number;
    discount: number;
    shipping: number;
    tax: number;
    total: number;
    paid: number;
    due: number;
    /** `paid`, `partial` or `due` */
    payment_status: string;
    payments: { method: string; amount: number; date: string | null }[];
    notes: string;
    footer: string;
  };
  /** Empty until a return or exchange exists; the page then shows what came back and what was refunded */
  returns: {
    number: string;
    date: string;
    refund: number;
    exchange: number;
    reason: string;
  }[];
  returned_total: number;
  net_total: number;
  expires_at: string;
}

export type InvoiceLookup =
  | { found: true; invoice: PublicInvoice; saleId: number; consumerId: number }
  | { found: false };

const SALE_TYPE = 'sale';

/** Reads an invoice by its link token. Every reason to refuse (unknown token, revoked, expired, sale deleted) looks the same to the caller. */
@Injectable()
export class InvoicePublicService {
  private readonly logger = new Logger(InvoicePublicService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly sales: SalesService,
    private readonly salesPdf: SalesPdfService,
  ) {}

  /** The live link and its sale, or null when the link is unknown, revoked, expired or its sale was deleted */
  private async liveLink(token: string, now = new Date()) {
    if (!isPlausibleInvoiceToken(token)) return null;
    const link = await this.prisma.invoiceLink.findUnique({
      where: { token },
      include: {
        sale: { select: { deleted_at: true, sale_type: true } },
      },
    });
    if (!link) return null;
    if (link.revoked_at || link.expires_at <= now) return null;
    // Deleting a sale revokes its link; restoring the sale brings the same link back
    if (link.sale.deleted_at || link.sale.sale_type !== SALE_TYPE) return null;
    return link;
  }

  async find(token: string): Promise<InvoiceLookup> {
    const link = await this.liveLink(token);
    if (!link) return { found: false };
    const sale = await this.loadSale(link.sale_id, link.consumer_id);
    if (!sale) return { found: false };
    const data = await this.salesPdf.getSaleReceiptData(sale);
    return {
      found: true,
      saleId: link.sale_id,
      consumerId: link.consumer_id,
      invoice: toPublicInvoice(sale, data, link.expires_at),
    };
  }

  /** The receipt PDF of the invoice's sale, made by the same service as the POS receipt */
  async pdf(
    token: string,
  ): Promise<{ buffer: Buffer; filename: string } | null> {
    const link = await this.liveLink(token);
    if (!link) return null;
    const sale = await this.loadSale(link.sale_id, link.consumer_id);
    if (!sale) return null;
    const buffer = await this.salesPdf.generateSaleReceiptPdf(sale);
    return { buffer, filename: `invoice-${sale.sale_number}.pdf` };
  }

  private async loadSale(saleId: number, consumerId: number) {
    try {
      return await this.sales.findOne(saleId, consumerId);
    } catch (error) {
      this.logger.warn(
        `Invoice sale ${saleId} could not be loaded: ${(error as Error).message}`,
      );
      return null;
    }
  }
}

const money = (value: unknown) => Math.round((Number(value) || 0) * 100) / 100;

export function toPublicInvoice(
  sale: any,
  data: ReceiptPdfData,
  expiresAt: Date,
): PublicInvoice {
  const refunded = money(sale.return_summary?.total_refund);
  const total = money(data.totalAmount);
  const due = money(data.dueAmount);
  return {
    shop: {
      name: data.storeName,
      logo_url: data.logoPath,
      branch_name: data.branchName,
      address: data.branchAddress,
      phone: data.branchPhone,
      email: data.branchEmail,
      vat_registration_number: data.vatRegistrationNumber,
    },
    invoice: {
      number: data.saleNumber,
      date: data.saleDate.toISOString(),
      customer_name: data.customerName,
      currency_symbol: data.currencySymbol,
      currency_position: data.currencyPosition,
      items: data.items.map((item, index) => ({
        name: item.productName,
        variant: item.variantName,
        quantity: item.quantity,
        unit_price: money(item.unitPrice),
        discount: money(item.totalDiscount),
        line_total: money(item.lineTotal),
        returned_quantity: Number(sale.items?.[index]?.returned_quantity) || 0,
      })),
      subtotal: money(data.subtotal),
      discount: money(data.discountAmount + data.promotionDiscount),
      shipping: money(data.shippingCost),
      tax: money(data.taxAmount),
      total,
      paid: money(data.receivedAmount),
      due,
      payment_status:
        due <= 0 ? 'paid' : money(data.receivedAmount) > 0 ? 'partial' : 'due',
      payments: data.payments.map((payment) => ({
        method: payment.method,
        amount: money(payment.amount),
        date: payment.date ? payment.date.toISOString() : null,
      })),
      notes: data.notes,
      footer: data.footerTerms,
    },
    returns: (sale.returns ?? []).map((record: any) => ({
      number: String(record.return_number),
      date: new Date(record.return_date).toISOString(),
      refund: money(record.total_refund),
      exchange: money(record.total_exchange),
      reason: record.reason ?? '',
    })),
    returned_total: refunded,
    net_total: money(total - refunded),
    expires_at: expiresAt.toISOString(),
  };
}
