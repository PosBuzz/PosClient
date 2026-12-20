import {
  Injectable,
  NotFoundException,
  BadRequestException,
  Logger,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import { validatePurchase } from '../utils/validate-purchase.util';
import { PrismaService } from '../../../prisma/prisma.service';
import { CreateInventoryBatchDto } from '../dto/create-inventory-batch.dto';
import { UpdateInventoryBatchDto } from '../dto/update-inventory-batch.dto';
import { errorStack } from '../../../common/utils/error.util';
import { priceChanged as pricesDiffer } from '../../product/utils/price.util';
import { isClientError } from '../../../common/errors/client-error';
import {
  asQty,
  variantsRefusingDecimals,
  wholeNumbersOnly,
} from '../../../common/utils/quantity';

@Injectable()
export class InventoryBatchService {
  private readonly logger = new Logger(InventoryBatchService.name);
  constructor(private prisma: PrismaService) {}

  async create(
    consumerId: number,
    userId: number,
    dto: CreateInventoryBatchDto,
  ) {
    try {
      validatePurchase(dto.quantity, dto.cost_price, dto.payments);
      // Verify variant belongs to consumer
      const variant = await this.prisma.productVariant.findFirst({
        where: {
          id: dto.variant_id,
          product: { consumer_id: consumerId },
        },
      });

      if (!variant) {
        throw new NotFoundException('Product variant not found');
      }
      if (
        (
          await variantsRefusingDecimals(this.prisma, [
            { variant_id: variant.id, quantity: dto.quantity },
          ])
        ).length
      ) {
        throw new BadRequestException(wholeNumbersOnly(variant.id));
      }

      // Verify branch belongs to consumer (if provided)
      if (dto.branch_id) {
        const branch = await this.prisma.branch.findFirst({
          where: {
            id: dto.branch_id,
            consumer_id: consumerId,
          },
        });

        if (!branch) {
          throw new NotFoundException('Branch not found');
        }
      }

      await this.assertVendorOwned(dto.vendor_id, consumerId);

      // Check if batch number already exists for this variant
      const existingBatch = await this.prisma.inventoryBatch.findFirst({
        where: {
          batch_number: dto.batch_number,
          variant_id: dto.variant_id,
        },
      });

      if (existingBatch) {
        // Helper function to normalize dates to YYYY-MM-DD for accurate comparison
        const formatDate = (
          date: Date | string | null | undefined,
        ): string | null => {
          if (!date) return null;
          return new Date(date).toISOString().split('T')[0];
        };

        const existingExpiry = formatDate(existingBatch.expiry_date);
        const newExpiry = formatDate(dto.expiry_date);

        if (existingExpiry !== newExpiry) {
          // Batch number matches, but expiry date does NOT match
          throw new BadRequestException(
            `Batch number "${dto.batch_number}" already exists for this variant, but the expiry date does not match the existing record.`,
          );
        }

        // Batch number AND expiry date both match (Exact duplicate)
        throw new BadRequestException(
          `Batch number "${dto.batch_number}" already exists for this variant with the same expiry date.`,
        );
      }

      // Create batch and audit log in transaction
      const batch = await this.prisma.$transaction(async (prisma) => {
        if (
          dto.regular_price !== undefined ||
          dto.wholesale_price !== undefined
        ) {
          const regularChanged = pricesDiffer(
            dto.regular_price,
            variant.regular_price,
          );
          const wholesaleChanged = pricesDiffer(
            dto.wholesale_price,
            variant.wholesale_price,
          );

          await prisma.productVariant.update({
            where: { id: dto.variant_id },
            data: {
              regular_price: dto.regular_price,
              wholesale_price: dto.wholesale_price,
            },
          });

          if (regularChanged || wholesaleChanged) {
            await prisma.priceHistory.create({
              data: {
                variant_id: dto.variant_id,
                regular_price:
                  dto.regular_price ?? variant.regular_price.toString(),
                wholesale_price:
                  dto.wholesale_price ?? variant.wholesale_price?.toString(),
              },
            });
          }
        }

        // A purchase is only paid up to what was actually paid: no payment
        // means due. A free batch (zero cost) has nothing to pay.
        const totalCost = Number(dto.cost_price) * dto.quantity;
        const paidAmount = (dto.payments ?? []).reduce(
          (sum, p) => sum + Number(p.amount),
          0,
        );
        const paymentStatus =
          totalCost <= 0 || paidAmount >= totalCost
            ? 'paid'
            : paidAmount > 0
              ? 'partial'
              : 'due';

        const newBatch = await prisma.inventoryBatch.create({
          data: {
            variant_id: dto.variant_id,
            branch_id: dto.branch_id,
            batch_number: dto.batch_number,
            quantity: dto.quantity,
            cost_price: dto.cost_price,
            vendor_id: dto.vendor_id,
            location: dto.location?.trim() || null,
            expiry_date: dto.expiry_date ? new Date(dto.expiry_date) : null,
            payment_status: paymentStatus,
            paid_amount: paidAmount,
          },
          include: {
            variant: {
              include: {
                product: {
                  select: { id: true, name: true },
                },
              },
            },
            branch: {
              select: { id: true, name: true },
            },
            vendor: {
              select: { id: true, name: true },
            },
          },
        });

        // Create audit log for purchase in
        if (dto.quantity > 0) {
          await prisma.inventoryAuditLog.create({
            data: {
              consumer_id: consumerId,
              branch_id: dto.branch_id,
              variant_id: dto.variant_id,
              batch_id: newBatch.id,
              inventoryBatchId: newBatch.id,
              event_type: 'PURCHASE_IN',
              quantity_delta: dto.quantity,
              quantity_after: newBatch.quantity,
              reference_id: newBatch.id,
              reference_type: 'inventory_batches',
              notes: `Purchase batch ${dto.batch_number} - Qty: ${dto.quantity}`,
              created_by_user_id: userId,
            },
          });
        }

        // Create purchase payment records if provided
        if (dto.payments && dto.payments.length > 0) {
          await Promise.all(
            dto.payments.map((payment) =>
              prisma.purchasePayment.create({
                data: {
                  batch_id: newBatch.id,
                  payment_method: payment.payment_method,
                  payment_type: (payment.payment_type as any) || null,
                  amount: payment.amount,
                  reference: payment.reference || null,
                },
              }),
            ),
          );
        }

        return newBatch;
      });

      return batch;
    } catch (error) {
      if (isClientError(error)) throw error;
      this.logger.error(
        `Error creating inventory batch for consumer ${consumerId}`,
        errorStack(error),
      );
      throw new HttpException(
        'Failed to create inventory batch',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  private async assertVendorOwned(
    vendorId: number | null | undefined,
    consumerId: number,
  ) {
    if (vendorId === undefined || vendorId === null) return;
    const vendor = await this.prisma.vendor.findFirst({
      where: { id: vendorId, consumer_id: consumerId },
      select: { id: true },
    });
    if (!vendor) {
      throw new NotFoundException('Vendor not found');
    }
  }

  async findAll(
    consumerId: number,
    options: {
      page?: number;
      limit?: number;
      search?: string;
      branch_id?: number;
      variant_id?: number;
      category_id?: number;
    } = {},
  ) {
    try {
      const {
        page = 1,
        limit,
        search,
        branch_id,
        variant_id,
        category_id,
      } = options;

      // Only apply pagination if limit is specified
      const skip = limit ? (page - 1) * limit : undefined;

      const whereClause: any = {
        variant: {
          product: {
            consumer_id: consumerId,
          },
        },
      };

      if (category_id) whereClause.variant.product.category_id = category_id;

      if (search) {
        whereClause.OR = [
          { batch_number: { contains: search, mode: 'insensitive' } },
          { location: { contains: search, mode: 'insensitive' } },
          { variant: { name: { contains: search, mode: 'insensitive' } } },
          {
            variant: {
              product: { name: { contains: search, mode: 'insensitive' } },
            },
          },
        ];
      }

      if (branch_id) {
        whereClause.branch_id = branch_id;
      }

      if (variant_id) {
        whereClause.variant_id = variant_id;
      }

      const [batches, total] = await Promise.all([
        this.prisma.inventoryBatch.findMany({
          where: whereClause,
          include: {
            variant: {
              include: {
                product: {
                  select: { id: true, name: true },
                },
              },
            },
            branch: {
              select: { id: true, name: true },
            },
            vendor: {
              select: { id: true, name: true },
            },
            purchasePayments: {
              orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
            },
          },
          skip,
          take: limit,
          orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
        }),
        this.prisma.inventoryBatch.count({ where: whereClause }),
      ]);

      return {
        data: batches,
        meta: {
          total,
          page,
          limit: limit || total,
          totalPages: limit ? Math.ceil(total / limit) : 1,
        },
      };
    } catch (error) {
      if (isClientError(error)) throw error;
      this.logger.error(
        `Error finding all inventory batches for ${consumerId}`,
        errorStack(error),
      );
      throw new HttpException(
        'Failed to find inventory batches',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  async findOne(id: number, consumerId: number) {
    try {
      const batch = await this.prisma.inventoryBatch.findFirst({
        where: {
          id,
          variant: {
            product: {
              consumer_id: consumerId,
            },
          },
        },
        include: {
          variant: {
            include: {
              product: {
                select: { id: true, name: true },
              },
            },
          },
          branch: {
            select: { id: true, name: true },
          },
          vendor: {
            select: { id: true, name: true },
          },
          purchasePayments: {
            orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
          },
        },
      });

      if (!batch) {
        throw new NotFoundException(`Inventory batch with ID ${id} not found`);
      }

      return batch;
    } catch (error) {
      if (isClientError(error)) throw error;
      this.logger.error(
        `Error finding inventory batch ${id} for consumer ${consumerId}`,
        errorStack(error),
      );
      throw new HttpException(
        'Failed to find inventory batch',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  /**
   * Who got units of this batch: one row per sale line that drew from it, newest first (for a recall or a complaint).
   * Deleted sales and quotations are left out; `returned_quantity` says how much came back.
   */
  async sales(id: number, consumerId: number) {
    const batch = await this.prisma.inventoryBatch.findFirst({
      where: { id, variant: { product: { consumer_id: consumerId } } },
      select: { id: true, batch_number: true },
    });
    if (!batch) {
      throw new NotFoundException(`Inventory batch with ID ${id} not found`);
    }
    const rows = await this.prisma.saleItemBatch.findMany({
      where: {
        batch_id: id,
        sale_item: {
          sale: {
            consumer_id: consumerId,
            deleted_at: null,
            sale_type: { not: 'quotation' },
          },
        },
      },
      orderBy: { id: 'desc' },
      select: {
        quantity: true,
        returned_quantity: true,
        sale_item: {
          select: {
            sale: {
              select: {
                id: true,
                sale_number: true,
                sale_date: true,
                customer_id: true,
                customer_name: true,
                customer_phone: true,
              },
            },
          },
        },
      },
    });
    return {
      batch,
      sales: rows.map((row) => ({
        sale_id: row.sale_item.sale.id,
        sale_number: row.sale_item.sale.sale_number,
        sale_date: row.sale_item.sale.sale_date,
        customer_id: row.sale_item.sale.customer_id,
        customer_name: row.sale_item.sale.customer_name,
        customer_phone: row.sale_item.sale.customer_phone,
        quantity: row.quantity,
        returned_quantity: row.returned_quantity,
      })),
    };
  }

  async update(id: number, consumerId: number, dto: UpdateInventoryBatchDto) {
    try {
      const _batch = await this.findOne(id, consumerId);

      // Branch and vendor ids come from the client: they must belong to this
      // tenant, or a batch could be moved into someone else's branch
      if (dto.branch_id !== undefined) {
        const branch = await this.prisma.branch.findFirst({
          where: { id: dto.branch_id, consumer_id: consumerId },
          select: { id: true },
        });
        if (!branch) {
          throw new NotFoundException('Branch not found');
        }
      }
      await this.assertVendorOwned(dto.vendor_id, consumerId);

      const updatedBatch = await this.prisma.inventoryBatch.update({
        where: { id },
        data: {
          cost_price: dto.cost_price,
          branch_id: dto.branch_id,
          vendor_id: dto.vendor_id,
          location:
            dto.location === undefined
              ? undefined
              : dto.location?.trim() || null,
          expiry_date: dto.expiry_date ? new Date(dto.expiry_date) : null,
        },
      });

      if (
        dto.regular_price !== undefined ||
        dto.wholesale_price !== undefined
      ) {
        const currentVariant =
          await this.prisma.productVariant.findUniqueOrThrow({
            where: { id: _batch.variant_id },
            select: { regular_price: true, wholesale_price: true },
          });
        const regularChanged = pricesDiffer(
          dto.regular_price,
          currentVariant.regular_price,
        );
        const wholesaleChanged = pricesDiffer(
          dto.wholesale_price,
          currentVariant.wholesale_price,
        );

        await this.prisma.productVariant.update({
          where: { id: _batch.variant_id },
          data: {
            regular_price: dto.regular_price,
            wholesale_price: dto.wholesale_price,
          },
        });

        if (regularChanged || wholesaleChanged) {
          await this.prisma.priceHistory.create({
            data: {
              variant_id: _batch.variant_id,
              regular_price:
                dto.regular_price ?? currentVariant.regular_price.toString(),
              wholesale_price:
                dto.wholesale_price ??
                currentVariant.wholesale_price?.toString(),
            },
          });
        }
      }

      return updatedBatch;
    } catch (error) {
      if (isClientError(error)) throw error;
      this.logger.error(
        `Error updating inventory batch ${id} for consumer ${consumerId}`,
        errorStack(error),
      );
      throw new HttpException(
        'Failed to update inventory batch',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  async remove(id: number, consumerId: number) {
    try {
      const batch = await this.findOne(id, consumerId);

      if (asQty(batch.quantity) > 0) {
        throw new BadRequestException(
          'Cannot delete a batch that still has stock. Reduce it to 0 with an inventory adjustment first; batches with history are kept for the audit trail.',
        );
      }

      await this.prisma.inventoryBatch.delete({
        where: { id },
      });

      return { success: true, message: 'Inventory batch deleted successfully' };
    } catch (error) {
      if (isClientError(error)) throw error;
      this.logger.error(
        `Error deleting inventory batch ${id} for consumer ${consumerId}`,
        errorStack(error),
      );
      throw new HttpException(
        'Failed to delete inventory batch',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }
}
