import { deleteApi, get, patch, post, put } from "./crud-api";
import { endpoints } from "./endpoints";
import type {
  Audience,
  AudienceCount,
  Automation,
  AutomationInput,
  Campaign,
  CampaignEstimate,
  CampaignInput,
  CampaignMeta,
  CampaignRecipient,
  CampaignSettings,
  CampaignSummary,
  EmailAllowance,
  MessageReport,
  MessageTemplate,
  PromoCode,
  SegmentFilter,
} from "../types/campaigns.types";

/** The Messaging → Campaigns screens' calls. Errors are shown with getErrorMessage by the caller. */
export const campaignsApi = {
  meta: (): Promise<CampaignMeta> => get(endpoints.campaignsMeta),
  list: (): Promise<Campaign[]> => get(endpoints.campaigns),
  emailAllowance: (): Promise<EmailAllowance> =>
    get(endpoints.campaignsEmailAllowance),
  get: (id: number): Promise<Campaign> => get(endpoints.campaign(id)),
  create: (input: CampaignInput): Promise<Campaign> =>
    post(endpoints.campaigns, input),
  update: (id: number, input: Partial<CampaignInput>): Promise<Campaign> =>
    patch(endpoints.campaign(id), input),
  remove: (id: number) => deleteApi(endpoints.campaign(id)),
  estimate: (input: {
    channel?: "SMS" | "EMAIL";
    body: string;
    segment_id: number | null;
    sender_id: string | null;
    opt_out_link: boolean;
  }): Promise<CampaignEstimate> => post(endpoints.campaignsEstimate, input),
  act: (
    id: number,
    action: "send" | "pause" | "resume" | "cancel",
  ): Promise<Campaign> => {
    const url = {
      send: endpoints.campaignSend,
      pause: endpoints.campaignPause,
      resume: endpoints.campaignResume,
      cancel: endpoints.campaignCancel,
    }[action](id);
    return post(url, {});
  },
  testSend: (
    id: number,
    target: string | { phone?: string; email?: string },
    key: string,
  ): Promise<{ status: string }> =>
    post(endpoints.campaignTestSend(id), {
      ...(typeof target === "string" ? { phone: target } : target),
      idempotency_key: key,
    }),
  recipients: (
    id: number,
    cursor?: number,
  ): Promise<{ items: CampaignRecipient[]; next_cursor: number | null }> =>
    get(endpoints.campaignRecipients(id), { cursor, limit: 50 }),
  report: (id: number): Promise<MessageReport> =>
    get(endpoints.campaignReport(id)),

  audiences: (): Promise<Audience[]> => get(endpoints.audiences),
  createAudience: (input: {
    name: string;
    filter: SegmentFilter;
  }): Promise<Audience> => post(endpoints.audiences, input),
  updateAudience: (
    id: number,
    input: { name?: string; filter?: SegmentFilter },
  ): Promise<Audience> => patch(endpoints.audience(id), input),
  removeAudience: (id: number) => deleteApi(endpoints.audience(id)),
  previewAudience: (filter: SegmentFilter): Promise<AudienceCount> =>
    post(endpoints.audiencePreview, { filter }),

  automations: (): Promise<Automation[]> => get(endpoints.automations),
  createAutomation: (input: AutomationInput): Promise<Automation> =>
    post(endpoints.automations, input),
  updateAutomation: (
    id: number,
    input: Partial<AutomationInput>,
  ): Promise<Automation> => patch(endpoints.automation(id), input),
  removeAutomation: (id: number) => deleteApi(endpoints.automation(id)),
  actAutomation: (
    id: number,
    action: "activate" | "pause",
  ): Promise<Automation> =>
    post(
      action === "activate"
        ? endpoints.automationActivate(id)
        : endpoints.automationPause(id),
      {},
    ),
  automationReport: (id: number): Promise<MessageReport> =>
    get(endpoints.automationReport(id)),

  promoCodes: (): Promise<{ total: number; items: PromoCode[] }> =>
    get(endpoints.promoCodes, { limit: 100 }),
  createPromoCode: (input: {
    code: string;
    promotion_id: number;
    max_redemptions?: number | null;
    expires_at?: string | null;
  }): Promise<PromoCode> => post(endpoints.promoCodes, input),
  updatePromoCode: (
    id: number,
    input: { active?: boolean },
  ): Promise<PromoCode> => patch(endpoints.promoCode(id), input),
  removePromoCode: (id: number) => deleteApi(endpoints.promoCode(id)),

  templates: (): Promise<MessageTemplate[]> => get(endpoints.messageTemplates),
  createTemplate: (input: {
    name: string;
    body: string;
  }): Promise<MessageTemplate> => post(endpoints.messageTemplates, input),
  updateTemplate: (
    id: number,
    input: { name?: string; body?: string },
  ): Promise<MessageTemplate> => patch(endpoints.messageTemplate(id), input),
  removeTemplate: (id: number) => deleteApi(endpoints.messageTemplate(id)),

  settings: (): Promise<CampaignSettings> => get(endpoints.campaignSettings),
  updateSettings: (
    change: Partial<CampaignSettings>,
  ): Promise<CampaignSettings> => put(endpoints.campaignSettings, change),
  summary: (): Promise<CampaignSummary> => get(endpoints.campaignSummary),
};
