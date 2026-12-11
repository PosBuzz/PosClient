import * as PDFDocument from 'pdfkit';
import { ReceiptPdfService } from './receipt-pdf.service';
import {
  DEFAULT_RECEIPT_SETTINGS,
  ReceiptPdfSettings,
} from '../preset/receipt-pdf-settings';

describe('ReceiptPdfService footer pinThankYouToBottom', () => {
  const data: any = { saleNumber: 'INV-1', footerTerms: '' };

  const draw = (
    footer: Partial<ReceiptPdfSettings['footer']>,
    startY = 200,
  ) => {
    const doc = new PDFDocument({
      size: 'A4',
      margins: DEFAULT_RECEIPT_SETTINGS.page.margins,
    });
    const ys: Record<string, number> = {};
    const pageAt: Record<string, number> = {};
    let pages = 0;
    doc.on('pageAdded', () => pages++);
    const text = doc.text.bind(doc);
    jest.spyOn(doc, 'text').mockImplementation(((t: any, ...rest: any[]) => {
      const y = rest.find(
        (r) => typeof r === 'number' && rest.indexOf(r) === 1,
      );
      pageAt[String(t)] = pages;
      ys[String(t)] = typeof y === 'number' ? y : doc.y;
      return text(t, ...rest);
    }) as any);
    const settings: ReceiptPdfSettings = {
      ...DEFAULT_RECEIPT_SETTINGS,
      footer: {
        ...DEFAULT_RECEIPT_SETTINGS.footer,
        showBarcode: false,
        showTerms: false,
        ...footer,
      },
    };
    const endY = (new ReceiptPdfService() as any).drawFooter(
      doc,
      data,
      settings,
      startY,
      495,
      50,
      null,
    );
    return { ys, pageAt, endY, doc, settings };
  };

  it('[BE-RCP-055] keeps the thank-you right under the content when not pinned', () => {
    const { ys } = draw({ pinThankYouToBottom: undefined });
    expect(ys['Thank you for your business!']).toBeLessThan(260);
    expect(draw({ pinThankYouToBottom: false }).ys).toEqual(
      draw({ pinThankYouToBottom: undefined }).ys,
    );
  });

  it('[BE-RCP-056] pins the thank-you block to the page bottom when enabled', () => {
    const { ys, doc, settings } = draw({ pinThankYouToBottom: true });
    const limit = doc.page.height - settings.page.margins.bottom;
    expect(ys['Thank you for your business!']).toBeGreaterThan(limit - 70);
    expect(ys['Powered by Posbuzz']).toBeLessThan(limit);
    expect(ys['Powered by Posbuzz']).toBeGreaterThan(
      ys['Thank you for your business!'],
    );
  });

  it('[BE-RCP-057] moves the whole block to a new page when it does not fit above the bottom', () => {
    const { pageAt } = draw({ pinThankYouToBottom: true }, 740);
    expect(pageAt['Thank you for your business!']).toBe(1);
    expect(pageAt['Powered by Posbuzz']).toBe(1);
  });
});
