import {
  ConflictException,
  Injectable,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { validateBody } from './campaign-template';

const isUnique = (error: unknown) =>
  error instanceof Prisma.PrismaClientKnownRequestError &&
  error.code === 'P2002';

/** Saved SMS texts (PLAN 22.5 and 23.3). A template may use every variable: whether a campaign can fill it is checked when the campaign is saved. */
@Injectable()
export class MessageTemplateService {
  constructor(private readonly prisma: PrismaService) {}

  list(consumerId: number) {
    return this.prisma.messageTemplate.findMany({
      where: { consumer_id: consumerId },
      orderBy: { name: 'asc' },
    });
  }

  async create(
    consumerId: number,
    userId: number | null,
    input: { name: string; body: string },
  ) {
    this.check(input.body);
    try {
      return await this.prisma.messageTemplate.create({
        data: {
          consumer_id: consumerId,
          name: input.name.trim(),
          body: input.body.trim(),
          created_by_user_id: userId,
        },
      });
    } catch (error) {
      if (isUnique(error)) {
        throw new ConflictException(
          'You already have a template with that name.',
        );
      }
      throw error;
    }
  }

  async update(
    consumerId: number,
    id: number,
    input: { name?: string; body?: string },
  ) {
    await this.find(consumerId, id);
    if (input.body !== undefined) this.check(input.body);
    try {
      return await this.prisma.messageTemplate.update({
        where: { id },
        data: {
          ...(input.name !== undefined && { name: input.name.trim() }),
          ...(input.body !== undefined && { body: input.body.trim() }),
        },
      });
    } catch (error) {
      if (isUnique(error)) {
        throw new ConflictException(
          'You already have a template with that name.',
        );
      }
      throw error;
    }
  }

  /** Campaigns keep their own copy of the text, so a template can always be deleted */
  async remove(consumerId: number, id: number): Promise<void> {
    await this.find(consumerId, id);
    await this.prisma.messageTemplate.delete({ where: { id } });
  }

  async find(consumerId: number, id: number) {
    const row = await this.prisma.messageTemplate.findFirst({
      where: { id, consumer_id: consumerId },
    });
    if (!row) throw new NotFoundException('Template not found.');
    return row;
  }

  private check(body: string) {
    // Only the text itself is checked here: unknown variables are mistakes; offer and code need a campaign to mean anything
    const problems = validateBody(body, {
      hasOfferUrl: true,
      hasUniqueCodes: true,
    });
    if (problems.length) throw new BadRequestException(problems.join(' '));
  }
}
