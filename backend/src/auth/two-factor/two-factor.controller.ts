import {
  Body,
  Controller,
  Get,
  Patch,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import { AdminAuthGuard } from '../guards/admin.auth.guard';
import { ClientAuthGuard } from '../guards/client.auth.guard';
import { ChallengeCodeDto, SetTwoFactorDto } from './two-factor.dto';
import { Subject, TwoFactorService } from './two-factor.service';

/**
 * The signed-in person's own two-step settings (PLAN 21.2 "Before enforcing" and 27.4 Q10a). One set of routes per app:
 * `/auth/2fa/client/*` for shop users, `/auth/2fa/admin/*` for super-admins. They need only a valid session: every
 * account may manage its own security, so there is no permission key (listed in AUTH_ONLY_ROUTES).
 */
abstract class OwnTwoFactor {
  protected abstract type: Subject['type'];
  constructor(protected readonly twoFactor: TwoFactorService) {}

  protected subject(req: Request): Subject {
    return { type: this.type, id: Number((req.user as { id: number }).id) };
  }
}

@UseGuards(ClientAuthGuard)
@Controller('auth/2fa/client')
export class ClientTwoFactorController extends OwnTwoFactor {
  protected type = 'USER' as const;

  constructor(twoFactor: TwoFactorService) {
    super(twoFactor);
  }

  @Get('status')
  status(@Req() req: Request) {
    return this.twoFactor.status(this.subject(req));
  }

  @Post('email/send-code')
  async sendEmailCode(@Req() req: Request) {
    return {
      challengeId: await this.twoFactor.startChallenge(
        this.subject(req),
        'CONFIRM_EMAIL',
        req.ip,
      ),
    };
  }

  @Post('email/confirm')
  confirm(@Req() req: Request, @Body() dto: ChallengeCodeDto) {
    return this.twoFactor.confirmEmail(
      this.subject(req),
      dto.challengeId,
      dto.code,
      req.ip,
    );
  }

  @Post('settings/send-code')
  async sendToggleCode(@Req() req: Request) {
    return {
      challengeId: await this.twoFactor.startChallenge(
        this.subject(req),
        'TOGGLE_TWO_FACTOR',
        req.ip,
      ),
    };
  }

  @Patch('settings')
  set(@Req() req: Request, @Body() dto: SetTwoFactorDto) {
    return this.twoFactor.setOwn(this.subject(req), dto, req.ip);
  }
}

@UseGuards(AdminAuthGuard)
@Controller('auth/2fa/admin')
export class AdminTwoFactorController extends OwnTwoFactor {
  protected type = 'SUPER_ADMIN' as const;

  constructor(twoFactor: TwoFactorService) {
    super(twoFactor);
  }

  @Get('status')
  status(@Req() req: Request) {
    return this.twoFactor.status(this.subject(req));
  }

  @Post('email/send-code')
  async sendEmailCode(@Req() req: Request) {
    return {
      challengeId: await this.twoFactor.startChallenge(
        this.subject(req),
        'CONFIRM_EMAIL',
        req.ip,
      ),
    };
  }

  @Post('email/confirm')
  confirm(@Req() req: Request, @Body() dto: ChallengeCodeDto) {
    return this.twoFactor.confirmEmail(
      this.subject(req),
      dto.challengeId,
      dto.code,
      req.ip,
    );
  }

  @Post('settings/send-code')
  async sendToggleCode(@Req() req: Request) {
    return {
      challengeId: await this.twoFactor.startChallenge(
        this.subject(req),
        'TOGGLE_TWO_FACTOR',
        req.ip,
      ),
    };
  }

  @Patch('settings')
  set(@Req() req: Request, @Body() dto: SetTwoFactorDto) {
    return this.twoFactor.setOwn(this.subject(req), dto, req.ip);
  }
}
