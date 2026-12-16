/**
 * Responses of /consumer/messaging/sms/* (backend/src/sms, docs/SYSTEM.md D-084 and D-085). The shared response
 * contracts (contracts/responses) have no SMS cases yet, so these are typed here by hand from the controllers.
 */
export interface SmsBalance {
  channel: string;
  balancePoisha: number;
  reservedPoisha: number;
  lowBalanceThresholdPoisha: number;
  low: boolean;
}

export type SmsRoute =
  | "MASKED_TRANSACTIONAL"
  | "MASKED_PROMOTIONAL"
  | "NONMASKED_TRANSACTIONAL"
  | "NONMASKED_PROMOTIONAL";

export interface SmsRoutePrice {
  route: SmsRoute;
  pricePoisha: number;
  platformFeePoisha: number;
  unitPoisha: number;
  overridden: boolean;
}

export interface SmsQuote {
  encoding: "GSM-7" | "UCS-2";
  units: number;
  segments: number;
  perSegment: number;
  route: SmsRoute;
  unitPoisha: number;
  totalPoisha: number;
  warnings: string[];
}

export type SmsLedgerKind = string;

export interface SmsLedgerEntry {
  id: string;
  kind: SmsLedgerKind;
  deltaPoisha: number;
  balanceAfterPoisha: number;
  reference: string | null;
  note: string | null;
  messageId: string | null;
  createdAt: string;
}

export interface SmsStatement {
  entries: SmsLedgerEntry[];
  nextBefore: string | null;
}

export interface SmsSenderId {
  id: number;
  sender: string;
  masked: boolean;
  shared: boolean;
  active: boolean;
  note: string | null;
  assigned: boolean;
  defaultTransactional: boolean;
  defaultPromotional: boolean;
}

export type MaskingStatus =
  "SUBMITTED" | "FORWARDED" | "APPROVED" | "REJECTED" | "CANCELLED";

export type MaskingDocumentKind =
  "TRADE_LICENCE" | "NID_PASSPORT" | "BIN_TIN" | "SIGNED_FORM";

export interface MaskingRequest {
  id: number;
  consumerId: number;
  brandName: string;
  status: MaskingStatus;
  feePoisha: number;
  note: string | null;
  adminNote: string | null;
  rejectReason: string | null;
  forwardedAt: string | null;
  decidedAt: string | null;
  sender: string | null;
  createdAt: string;
  documents: {
    kind: MaskingDocumentKind;
    url: string;
    publicId: string | null;
  }[];
}

export interface SubmitMaskingInput {
  brand_name: string;
  note?: string;
  documents: { kind: MaskingDocumentKind; url: string; public_id?: string }[];
}

export interface OptOutEntry {
  id: number;
  phone: string;
  source: string;
  createdAt: string;
}

export interface OptOutList {
  entries: OptOutEntry[];
  nextBefore: number | null;
}

export interface ComplianceSettings {
  promoCapPerWeek: number;
  /** null = the shop uses the platform default */
  customCap: number | null;
  optOutFooter: boolean;
}

export type SmsMessageStatus =
  | "QUEUED"
  | "SENDING"
  | "SENT"
  | "UNKNOWN"
  | "REJECTED"
  | "FAILED"
  | "NO_BALANCE"
  | "BLOCKED"
  | "OPTED_OUT"
  | "CAPPED"
  | "FLAGGED";

export type SmsDeliveryStatus = "DELIVERED" | "UNDELIVERED" | "UNKNOWN";

export interface SmsMessage {
  id: string;
  consumerId: number;
  to: string;
  senderId: string | null;
  type: "T" | "P";
  route: SmsRoute;
  purpose: string | null;
  body: string;
  encoding: string | null;
  segments: number;
  status: SmsMessageStatus;
  deliveryStatus: SmsDeliveryStatus | null;
  /** Plain words for the state, written by the server ("Sent, not delivered (charged)") */
  label: string;
  chargedPoisha: number | null;
  error: string | null;
  createdAt: string;
  sentAt: string | null;
  deliveredAt: string | null;
}

export interface SmsMessagePage {
  messages: SmsMessage[];
  nextBefore: string | null;
}

export interface SmsMessageFilter {
  to?: string;
  status?: SmsMessageStatus;
  delivery?: SmsDeliveryStatus;
  type?: "T" | "P";
  /** YYYY-MM-DD */
  from?: string;
  until?: string;
}

export interface SendSmsInput {
  to?: string;
  customer_id?: number;
  body: string;
  sender_id?: string;
  idempotency_key: string;
}

export type SendSmsResult =
  | {
      status: "accepted" | "duplicate" | "opted_out" | "capped" | "flagged";
      message_id: string;
      message_status: SmsMessageStatus;
    }
  | {
      status: "no_balance";
      message_id: string;
      needed_poisha: number;
      available_poisha: number;
    };

/** One day and route of the shop's usage roll-up (GET /stats) */
export interface SmsDailyStat {
  day: string;
  route: SmsRoute;
  messages: number;
  segments: number;
  chargedPoisha: number;
  sent: number;
  delivered: number;
  undelivered: number;
  failed: number;
  noBalance: number;
  heldByRules: number;
}

// ---------------------------------------------------------------------------------------------------------------------
// Digital invoice (PLAN 24, Step 4): backend/src/invoice. These routes answer in snake_case.

export type InvoiceChannel = "SMS" | "EMAIL" | "BOTH";

export interface InvoiceSettings {
  /** null: the default rule, on while the shop has SMS credit */
  enabled: boolean | null;
  /** What `enabled` means right now */
  effective_enabled: boolean;
  channel: InvoiceChannel;
  exclude_walk_in: boolean;
  disabled_branch_ids: number[];
  /** null: the system text */
  template: string | null;
  default_template: string;
  template_max_length: number;
  placeholders: string[];
  sender_id: string | null;
  send_on_return: boolean;
  /** A link of the real length, for the cost preview */
  sample_link: string;
  branches: { id: number; name: string }[];
}

export type InvoiceSettingsChange = Partial<{
  enabled: boolean | null;
  channel: InvoiceChannel;
  exclude_walk_in: boolean;
  disabled_branch_ids: number[];
  template: string | null;
  sender_id: string | null;
  send_on_return: boolean;
}>;

export type InvoiceChannelResult =
  | "queued"
  | "sent"
  | "duplicate"
  | "no_balance"
  | "opted_out"
  | "invalid_number"
  | "not_available"
  | "blocked"
  | "suppressed"
  | "skipped";

/** What "Resend invoice" did, per channel; `skipped` says why nothing was tried */
export interface InvoiceResendResult {
  skipped: string | null;
  sms: InvoiceChannelResult | null;
  email: InvoiceChannelResult | null;
  link: string | null;
}
