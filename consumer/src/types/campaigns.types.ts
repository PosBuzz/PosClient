/** Shapes of /consumer/campaigns, /audiences, /automations, /promo-codes, /campaign-settings and /messaging/templates (snake_case, as the API sends them). */

export type CampaignKind = "ONE_TIME" | "PERIOD" | "RECURRING";
export type CampaignStatus =
  "DRAFT" | "SCHEDULED" | "RUNNING" | "PAUSED" | "COMPLETED" | "CANCELLED";
export type RunStatus =
  | "PENDING"
  | "EXPANDING"
  | "PAUSED"
  | "COMPLETED"
  | "STOPPED"
  | "CANCELLED"
  | "FAILED";

export interface Recurrence {
  frequency: "DAILY" | "WEEKLY" | "MONTHLY" | "CRON";
  minute?: number;
  weekdays?: number[];
  day_of_month?: number;
  cron?: string;
}

export interface CampaignRun {
  id: number;
  campaign_id: number;
  scheduled_for: string;
  status: RunStatus;
  audience_total: number;
  accepted: number;
  skipped: number;
  failed: number;
  error: string | null;
  started_at: string | null;
  finished_at: string | null;
}

export type CampaignChannel = "SMS" | "EMAIL";

export interface Campaign {
  id: number;
  name: string;
  kind: CampaignKind;
  channel: CampaignChannel;
  /** Email campaigns only */
  subject: string | null;
  status: CampaignStatus;
  body: string;
  template_id: number | null;
  segment_id: number | null;
  sender_id: string | null;
  promotion_id: number | null;
  unique_codes: boolean;
  offer_url: string | null;
  opt_out_link: boolean;
  start_at: string | null;
  end_at: string | null;
  send_minute: number | null;
  recurrence: Recurrence | null;
  next_run_at: string | null;
  last_run_at: string | null;
  last_run?: CampaignRun | null;
  runs?: CampaignRun[];
  segment?: { id?: number; name: string } | null;
}

export interface CampaignInput {
  name: string;
  kind: CampaignKind;
  /** Chosen when the campaign is made; it cannot change afterwards */
  channel?: CampaignChannel;
  subject?: string | null;
  body: string;
  template_id?: number | null;
  segment_id?: number | null;
  sender_id?: string | null;
  promotion_id?: number | null;
  unique_codes?: boolean;
  offer_url?: string | null;
  opt_out_link?: boolean;
  start_at?: string | null;
  end_at?: string | null;
  send_minute?: number | null;
  recurrence?: Recurrence | null;
}

/** This month's campaign email allowance (D-120); `limit: null` means the plan has no limit */
export interface EmailAllowance {
  limit: number | null;
  used: number;
  remaining: number | null;
  month: string;
  resets_on: string;
  /** "1 January" */
  resets_text: string;
}

export interface CampaignEstimate {
  channel?: CampaignChannel;
  /** Email campaigns only: does the audience fit in what is left this month */
  email_allowance?: EmailAllowance & {
    audience: number;
    will_send: number;
    fits: boolean;
    message: string | null;
  };
  audience: { reachable: number; opted_out: number };
  sender: string | null;
  sender_problem: string | null;
  sample_text: string;
  segments: number;
  encoding: string;
  unit_poisha: number;
  per_message_poisha: number;
  estimated_total_poisha: number;
  balance_poisha: number;
  shortfall_poisha: number;
  shortfall_text: string | null;
  warnings: { code: string; message: string }[];
}

export interface CampaignRecipient {
  id: number;
  run_id: number;
  customer_name: string | null;
  /** Null for a recipient of an email campaign */
  phone: string | null;
  email?: string | null;
  status: string;
  error: string | null;
  message_status: string | null;
  delivery_status: string | null;
  charged_poisha: number;
}

export interface MessageReport {
  recipients: number;
  sent: number;
  delivered: number;
  sent_not_delivered: number;
  failed: number;
  held_back: number;
  cost_poisha: number;
  clicks: number;
  clickers: number;
  codes_made: number;
  codes_redeemed: number;
  sales_attributed: number;
  sales_attributed_amount: number;
  attribution_days: number;
  /** Email campaigns: the provider said the address bounced / the person marked it as spam */
  bounced?: number;
  complained?: number;
}

export interface SegmentFilter {
  mode: "FILTER" | "LIST";
  customer_types?: string[];
  has_email?: boolean;
  birthday_month?: number;
  min_spent?: number;
  max_spent?: number;
  min_orders?: number;
  max_orders?: number;
  last_purchase_days_min?: number;
  last_purchase_days_max?: number;
  never_purchased?: boolean;
  has_due?: boolean;
  min_points?: number;
  max_points?: number;
  ordered_online?: boolean;
  phones?: string[];
  consent?: boolean;
}

export interface Audience {
  id: number;
  name: string;
  filter: SegmentFilter;
}

export interface AudienceCount {
  reachable: number;
  opted_out: number;
}

export type AutomationTrigger =
  | "AFTER_SALE"
  | "DAYS_SINCE_LAST_PURCHASE"
  | "DAYS_AFTER_FIRST_PURCHASE"
  | "BIRTHDAY"
  | "POINTS_REACHED"
  | "DUE_REMINDER"
  | "ORDER_STATUS";

export interface Automation {
  id: number;
  name: string;
  trigger: AutomationTrigger;
  status: "DRAFT" | "ACTIVE" | "PAUSED";
  params: {
    days?: number;
    before_days?: number;
    points?: number;
    to_status?: string;
  };
  delay_minutes: number;
  window_start: string | null;
  window_end: string | null;
  body: string;
  /** SMS (default) or EMAIL (D-132); chosen when the automation is made */
  channel: "SMS" | "EMAIL";
  /** Email only */
  subject: string | null;
  segment_id: number | null;
  sender_id: string | null;
  promotion_id: number | null;
  unique_codes: boolean;
  offer_url: string | null;
  opt_out_link: boolean;
  occurrences?: Record<string, number>;
}

export type AutomationInput = Omit<
  Automation,
  "id" | "status" | "occurrences"
> & { template_id?: number | null };

export interface PromoCode {
  id: number;
  code: string;
  kind: "SHARED" | "UNIQUE";
  promotion_id: number;
  promotion: { id: number; name: string };
  max_redemptions: number | null;
  redeemed_count: number;
  expires_at: string | null;
  active: boolean;
}

export interface MessageTemplate {
  id: number;
  name: string;
  body: string;
}

export interface CampaignSettings {
  attribution_days: number;
  automation_minute: number;
  quiet_start_minute: number | null;
  quiet_end_minute: number | null;
}

export interface CampaignSummary {
  since: string;
  messages: number;
  delivered: number;
  cost_poisha: number;
  clicks: number;
  codes_redeemed: number;
}

export interface CampaignMeta {
  variables: Record<string, string>;
  triggers: Record<AutomationTrigger, string>;
}
