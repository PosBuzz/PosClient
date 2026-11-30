import {
  Controller,
  Get,
  NotFoundException,
  Param,
  Res,
  UseGuards,
} from '@nestjs/common';
import { Throttle, ThrottlerGuard } from '@nestjs/throttler';
import { Response } from 'express';
import { renderInvoiceGone, renderInvoicePage } from './invoice-page';
import { InvoicePublicService } from './invoice-public.service';

export const INVOICE_GONE_MESSAGE = 'This invoice is no longer available';

/** Said on every response: the page changes after a return, and search engines must never list it */
const privateHeaders = (res: Response) => {
  res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Referrer-Policy', 'no-referrer');
};

/**
 * The invoice page, at `/i/<token>` (outside the `/api/v1` prefix, see app.setup.ts). No sign-in: the unguessable token is the
 * key. Rate limited per client address. Step 5's storefront can serve the same path itself and read the JSON below.
 */
@UseGuards(ThrottlerGuard)
@Controller('i')
export class InvoicePageController {
  constructor(private readonly invoices: InvoicePublicService) {}

  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @Get(':token')
  async page(@Param('token') token: string, @Res() res: Response) {
    privateHeaders(res);
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    const found = await this.invoices.find(token);
    if (!found.found) return res.status(404).send(renderInvoiceGone());
    return res.send(renderInvoicePage(found.invoice, `/i/${token}/pdf`));
  }

  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Get(':token/pdf')
  async pdf(@Param('token') token: string, @Res() res: Response) {
    privateHeaders(res);
    const file = await this.invoices.pdf(token);
    if (!file) {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      return res.status(404).send(renderInvoiceGone());
    }
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Length', file.buffer.length);
    res.setHeader('Content-Disposition', `inline; filename="${file.filename}"`);
    return res.send(file.buffer);
  }
}

/** The same invoice as JSON, for a storefront page or an app: `GET /api/v1/public/invoices/:token` */
@UseGuards(ThrottlerGuard)
@Controller('public/invoices')
export class InvoicePublicApiController {
  constructor(private readonly invoices: InvoicePublicService) {}

  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @Get(':token')
  async get(
    @Param('token') token: string,
    @Res({ passthrough: true }) res: Response,
  ) {
    privateHeaders(res);
    const found = await this.invoices.find(token);
    if (!found.found) throw new NotFoundException(INVOICE_GONE_MESSAGE);
    return found.invoice;
  }
}
