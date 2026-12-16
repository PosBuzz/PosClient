import { deleteApi, get, patch, post } from "./crud-api";
import { endpoints } from "./endpoints";
import type {
  ComplianceSettings,
  InvoiceResendResult,
  InvoiceSettings,
  InvoiceSettingsChange,
  MaskingRequest,
  OptOutList,
  SendSmsInput,
  SendSmsResult,
  SmsBalance,
  SmsDailyStat,
  SmsMessage,
  SmsMessageFilter,
  SmsMessagePage,
  SmsQuote,
  SmsRoutePrice,
  SmsSenderId,
  SmsStatement,
  SubmitMaskingInput,
} from "../types/sms.types";

/** The Messaging screens' calls to /consumer/messaging/sms/* (errors are shown with getErrorMessage by the caller). */
export const smsApi = {
  balance: (): Promise<SmsBalance> => get(endpoints.smsBalance),
  prices: (): Promise<SmsRoutePrice[]> => get(endpoints.smsPrices),
  quote: (
    body: string,
    masked: boolean,
    type: "P" | "T" = "P",
  ): Promise<SmsQuote> => post(endpoints.smsQuote, { body, masked, type }),
  statement: (before?: string): Promise<SmsStatement> =>
    get(endpoints.smsStatement, { before, take: 25 }),
  setLowBalance: (poisha: number): Promise<SmsBalance> =>
    patch(endpoints.smsSettings, { low_balance_threshold_poisha: poisha }),
  send: (input: SendSmsInput): Promise<SendSmsResult> =>
    post(endpoints.smsSend, input),
  senderIds: (): Promise<SmsSenderId[]> => get(endpoints.smsSenderIds),
  maskingRequests: (): Promise<MaskingRequest[]> =>
    get(endpoints.smsMaskingRequests),
  submitMasking: (input: SubmitMaskingInput): Promise<MaskingRequest> =>
    post(endpoints.smsMaskingRequests, input),
  cancelMasking: (id: number): Promise<MaskingRequest> =>
    post(endpoints.smsCancelMaskingRequest(id), {}),
  optOuts: (before?: number): Promise<OptOutList> =>
    get(endpoints.smsOptOuts, { before, take: 50 }),
  addOptOut: (phone: string): Promise<{ phone: string; added: boolean }> =>
    post(endpoints.smsOptOuts, { phone }),
  removeOptOut: (phone: string): Promise<{ removed: boolean }> =>
    deleteApi(endpoints.smsOptOut(phone)),
  complianceSettings: (): Promise<ComplianceSettings> =>
    get(endpoints.smsComplianceSettings),
  updateComplianceSettings: (change: {
    promo_cap_per_week?: number | null;
    opt_out_footer?: boolean;
  }): Promise<ComplianceSettings> =>
    patch(endpoints.smsComplianceSettings, change),
  messages: (
    filter: SmsMessageFilter,
    before?: string,
  ): Promise<SmsMessagePage> =>
    get(endpoints.smsMessages, { ...filter, before, take: 25 }),
  stats: (from: string, to: string): Promise<SmsDailyStat[]> =>
    get(endpoints.smsStats, { from, to }),
  message: (id: string): Promise<SmsMessage> => get(endpoints.smsMessage(id)),
  invoiceSettings: (): Promise<InvoiceSettings> =>
    get(endpoints.invoiceSettings),
  updateInvoiceSettings: (
    change: InvoiceSettingsChange,
  ): Promise<InvoiceSettings> => patch(endpoints.invoiceSettings, change),
  resendInvoice: (
    saleId: number,
    idempotencyKey: string,
  ): Promise<InvoiceResendResult> =>
    post(endpoints.invoiceResend(saleId), { idempotency_key: idempotencyKey }),
};
