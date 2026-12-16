// Response shapes of /admin/messaging/* (backend/src/sms/*, D-084 and D-085). They are typed here because no SMS
// response is recorded in contracts/responses yet, so the contract-type generator has nothing to copy.

export const SMS_ROUTES = [
  "MASKED_TRANSACTIONAL",
  "MASKED_PROMOTIONAL",
  "NONMASKED_TRANSACTIONAL",
  "NONMASKED_PROMOTIONAL",
] as const;
export type SmsRoute = (typeof SMS_ROUTES)[number];

export const ROUTE_LABELS: Record<SmsRoute, string> = {
  MASKED_TRANSACTIONAL: "Masked, transactional",
  MASKED_PROMOTIONAL: "Masked, promotional",
  NONMASKED_TRANSACTIONAL: "Non-masked, transactional",
  NONMASKED_PROMOTIONAL: "Non-masked, promotional",
};

export interface RoutePrice {
  route: SmsRoute;
  pricePoisha: number;
  platformFeePoisha: number;
  unitPoisha: number;
  overridden: boolean;
}

export interface ServiceFee {
  code: string;
  amountPoisha: number;
}

export interface Balance {
  channel: string;
  balancePoisha: number;
  reservedPoisha: number;
  lowBalanceThresholdPoisha: number;
  low: boolean;
}

export interface StatementEntry {
  id: string;
  kind: string;
  deltaPoisha: number;
  balanceAfterPoisha: number;
  reference: string | null;
  note: string | null;
  messageId: string | null;
  createdAt: string;
}
export interface Statement {
  entries: StatementEntry[];
  nextBefore: string | null;
}

export interface CreditResult {
  replayed: boolean;
  entry: {
    id: string;
    kind: string;
    deltaPoisha: number;
    balanceAfterPoisha: number;
  };
}

export interface AuditRow {
  id: string;
  actor_admin_id: number | null;
  action: string;
  consumer_id: number | null;
  details: Record<string, unknown>;
  created_at: string;
}

export interface SenderId {
  id: number;
  sender: string;
  masked: boolean;
  shared: boolean;
  active: boolean;
  note: string | null;
  shops?: number[];
}
export interface ShopSender extends SenderId {
  assigned: boolean;
  defaultTransactional: boolean;
  defaultPromotional: boolean;
}

export type MaskingStatus =
  "SUBMITTED" | "FORWARDED" | "APPROVED" | "REJECTED" | "CANCELLED";
export const MASKING_STATUSES: MaskingStatus[] = [
  "SUBMITTED",
  "FORWARDED",
  "APPROVED",
  "REJECTED",
  "CANCELLED",
];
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
  documents: { kind: string; url: string; publicId: string | null }[];
}

export interface MessageRow {
  id: string;
  consumerId: number;
  to: string;
  senderId: string | null;
  type: "T" | "P";
  route: SmsRoute | null;
  purpose: string | null;
  body: string;
  encoding: string | null;
  segments: number | null;
  status: string;
  deliveryStatus: string | null;
  label: string;
  chargedPoisha: number | null;
  error: string | null;
  createdAt: string;
  sentAt: string | null;
  deliveredAt: string | null;
}
export interface FlaggedMessage extends MessageRow {
  flagCategory: string | null;
  flagKeyword: string | null;
}
export interface MessageLog {
  messages: MessageRow[];
  nextBefore: string | null;
}
export interface Keyword {
  id: number;
  keyword: string;
  category: string;
  active: boolean;
  created_at: string;
}
export interface DailyStat {
  consumerId: number;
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

export interface PlatformControls {
  promotionalPaused: boolean;
  transactionalPaused: boolean;
  reason: string | null;
}
export interface ShopControl {
  paused: boolean;
  reason: string | null;
}
export interface SendingWindow {
  enabled: boolean;
  startMinute: number;
  endMinute: number;
}

export interface ProviderBalance {
  configured: boolean;
  balance: { balancePoisha: number; expiresAt: string | null } | null;
}
export interface MasterSnapshot {
  id: number;
  checked_at: string;
  master_balance_poisha: number | null;
  master_expires_at: string | null;
  shops_total_poisha: number;
  alerts: string[];
}
export interface DeliveryRun {
  swept: number;
  polled: number;
  delivered: number;
  undelivered: number;
  confirmed: number;
  released: number;
  deferred: number;
}
export interface LedgerMismatch {
  consumer_id: number;
  channel: string;
  balance_poisha: number;
  reserved_poisha: number;
  ledger_balance: number;
  ledger_reserved: number;
}

export interface ShopOption {
  id: number;
  company_name: string;
  email?: string | null;
}

// Staging "Message preview" (D-140): what the capture providers kept instead of sending. Typed here, like the rest of /admin/messaging/*.
export interface CapturedSummary {
  id: string;
  channel: "SMS" | "EMAIL";
  created_at: string;
  recipient: string;
  subject: string | null;
  preview: string;
  from_address: string | null;
  kind: string | null;
  purpose: string | null;
  consumer_id: number | null;
  consumer_name: string | null;
  sms_segments: number | null;
  sms_encoding: string | null;
  length: number | null;
  charged_poisha: number | null;
}
export interface CapturedList {
  enabled: boolean;
  sms_provider: string;
  email_provider: string;
  retention_days: number;
  items: CapturedSummary[];
  total: number;
  page: number;
  limit: number;
}
export interface CapturedDetail extends CapturedSummary {
  body_text: string;
  body_html: string | null;
  reply_to: string | null;
  stream: string | null;
  headers: Record<string, string> | null;
}
