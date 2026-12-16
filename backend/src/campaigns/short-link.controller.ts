import {
  Controller,
  Get,
  Headers,
  Param,
  Post,
  Res,
  UseGuards,
} from '@nestjs/common';
import { Throttle, ThrottlerGuard } from '@nestjs/throttler';
import { Response } from 'express';
import { ShortLinkService } from './short-link.service';
import {
  renderLinkGone,
  renderUnsubscribePage,
  renderUnsubscribed,
} from './short-link-page';

const privateHeaders = (res: Response) => {
  res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Referrer-Policy', 'no-referrer');
};

/**
 * `/c/<token>`, outside the `/api/v1` prefix (app.setup.ts) so the address in an SMS stays short. No sign-in: the token is the
 * key. An offer link counts the click and redirects; an unsubscribe link shows a page whose button posts to
 * `/api/v1/public/c/<token>/unsubscribe` (a public path, so the page needs no CSRF cookie).
 */
@UseGuards(ThrottlerGuard)
@Controller('c')
export class ShortLinkController {
  constructor(private readonly links: ShortLinkService) {}

  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  @Get(':token')
  async open(
    @Param('token') token: string,
    @Headers('user-agent') userAgent: string | undefined,
    @Res() res: Response,
  ) {
    privateHeaders(res);
    const result = await this.links.click(token, userAgent);
    if (!result) {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      return res.status(404).send(renderLinkGone());
    }
    if (result.kind === 'redirect') return res.redirect(302, result.url);
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    return res.send(
      renderUnsubscribePage(
        result.shop_name,
        `/api/v1/public/c/${token}/unsubscribe`,
      ),
    );
  }
}

@UseGuards(ThrottlerGuard)
@Controller('public/c')
export class ShortLinkPublicController {
  constructor(private readonly links: ShortLinkService) {}

  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Post(':token/unsubscribe')
  async unsubscribe(@Param('token') token: string, @Res() res: Response) {
    privateHeaders(res);
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    const done = await this.links.unsubscribe(token);
    if (!done) return res.status(404).send(renderLinkGone());
    return res.send(renderUnsubscribed(done.shop_name));
  }
}
