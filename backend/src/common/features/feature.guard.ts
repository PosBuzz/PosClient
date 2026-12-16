import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Request } from 'express';
import { featureLabel } from './feature-keys';
import { REQUIRED_FEATURE } from './feature-metadata';
import { FeatureService } from './feature.service';

@Injectable()
export class FeatureGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly features: FeatureService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const metadata = this.reflector.getAllAndOverride<
      string | string[] | undefined
    >(REQUIRED_FEATURE, [context.getHandler(), context.getClass()]);
    // One feature, or several of which the shop needs any one (messaging works with SMS or email)
    const required = ([] as string[]).concat(metadata ?? []);
    if (required.length === 0) return true;

    const user = context.switchToHttp().getRequest<Request>().user as
      | { consumer_id?: number }
      | undefined;
    // The feature check follows ClientAuthGuard; reaching it without a shop user is a wiring mistake
    if (!user?.consumer_id) {
      throw new UnauthorizedException('Please sign in again.');
    }

    for (const key of required) {
      if (await this.features.has(Number(user.consumer_id), key)) return true;
    }
    throw new ForbiddenException(
      `Your plan doesn't include ${required.map(featureLabel).join(' or ')}.`,
    );
  }
}
