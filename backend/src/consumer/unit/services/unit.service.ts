import {
  Injectable,
  NotFoundException,
  ConflictException,
  Logger,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import { PrismaService } from '../../../prisma/prisma.service';
import { CreateUnitDto } from '../dto/create-unit.dto';
import { UpdateUnitDto } from '../dto/update-unit.dto';
import { errorStack } from '../../../common/utils/error.util';
import { isClientError } from '../../../common/errors/client-error';

@Injectable()
export class UnitService {
  private readonly logger = new Logger(UnitService.name);
  constructor(private readonly prismaService: PrismaService) {}
  async create(createUnitDto: CreateUnitDto, consumerId: number) {
    try {
      // Check if unit with the same name already exists for this consumer
      const existingUnit = await this.prismaService.unit.findFirst({
        where: {
          name: createUnitDto.name,
          consumer_id: consumerId,
        },
      });

      if (existingUnit) {
        throw new ConflictException(
          `Unit with name "${createUnitDto.name}" already exists`,
        );
      }

      const result = await this.prismaService.unit.create({
        data: {
          name: createUnitDto.name,
          allow_decimals: createUnitDto.allow_decimals ?? false,
          consumer_id: consumerId,
        },
      });

      return result;
    } catch (error) {
      if (isClientError(error)) throw error;
      this.logger.error(
        `Error creating unit for consumer ${consumerId}`,
        errorStack(error),
      );
      throw new HttpException(
        'Failed to create unit',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }
  async findAll(consumerId: number) {
    return this.prismaService.unit.findMany({
      where: { consumer_id: consumerId },
      orderBy: { name: 'asc' },
    });
  }
  async findOne(id: number, consumerId: number) {
    try {
      const unit = await this.prismaService.unit.findFirst({
        where: {
          id,
          consumer_id: consumerId,
        },
      });

      if (!unit) {
        throw new NotFoundException(`Unit with ID ${id} not found`);
      }

      return unit;
    } catch (error) {
      if (isClientError(error)) throw error;
      this.logger.error(
        `Error fetching unit with ID ${id} for consumer ${consumerId}`,
        errorStack(error),
      );
      throw new HttpException(
        'Failed to fetch unit',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }
  async update(id: number, updateUnitDto: UpdateUnitDto, consumerId: number) {
    try {
      // First check if the unit exists and belongs to this consumer
      await this.findOne(id, consumerId);

      // Check if another unit with the same name already exists for this consumer
      const existingUnit = updateUnitDto.name
        ? await this.prismaService.unit.findFirst({
            where: {
              name: updateUnitDto.name,
              consumer_id: consumerId,
              id: { not: id }, // Exclude the current unit being updated
            },
          })
        : null;

      if (existingUnit) {
        throw new ConflictException(
          `Unit with name "${updateUnitDto.name}" already exists`,
        );
      }

      // Whole numbers only from now on: refused while stock of a product of this unit still has a fraction
      if (updateUnitDto.allow_decimals === false) {
        const [{ count }] = await this.prismaService.$queryRaw<
          { count: bigint }[]
        >`
          SELECT COUNT(*) AS count
          FROM inventory_batches b
          JOIN product_variants v ON v.id = b.variant_id
          WHERE v.sale_unit_id = ${id}
            AND (b.quantity <> TRUNC(b.quantity) OR b.reserved_quantity <> TRUNC(b.reserved_quantity))`;
        if (Number(count) > 0) {
          throw new ConflictException(
            'Some stock of products with this unit has decimals (such as 1.5). Sell or adjust it to a whole number first, then turn decimals off.',
          );
        }
      }

      const result = await this.prismaService.unit.update({
        where: { id },
        data: {
          ...(updateUnitDto.name !== undefined
            ? { name: updateUnitDto.name }
            : {}),
          ...(updateUnitDto.allow_decimals !== undefined
            ? { allow_decimals: updateUnitDto.allow_decimals }
            : {}),
        },
      });

      return result;
    } catch (error) {
      if (isClientError(error)) throw error;
      this.logger.error(
        `Error updating unit with ID ${id} for consumer ${consumerId}`,
        errorStack(error),
      );
      throw new HttpException(
        'Failed to update unit',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }
  async remove(id: number, consumerId: number) {
    try {
      // First check if the unit exists and belongs to this consumer
      await this.findOne(id, consumerId);
      await this.prismaService.unit.delete({
        where: { id },
      });

      return { success: true };
    } catch (error) {
      if (isClientError(error)) throw error;
      this.logger.error(
        `Error deleting unit with ID ${id} for consumer ${consumerId}`,
        errorStack(error),
      );
      throw new HttpException(
        'Failed to delete unit',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }
}
