const apiBaseUrl = String(import.meta.env.VITE_API_BASE_URL || "").replace(
  /\/+$/,
  "",
);
export const baseUrlWithPrefix = /\/api\/v1$/.test(apiBaseUrl)
  ? apiBaseUrl
  : `${apiBaseUrl}/api/v1`;
export const endpoints = {
  csrfToken: "/auth/csrf-token",
  storeDomains: "/admin/store/domains",
  storeDomainSuspend: (id: number) => `/admin/store/domains/${id}/suspend`,
  storeDomainResume: (id: number) => `/admin/store/domains/${id}/resume`,
  login: "/auth/login-superadmin",
  twoFactorVerify: "/auth/2fa/verify",
  twoFactorResend: "/auth/2fa/resend",
  twoFactorStatus: "/auth/2fa/admin/status",
  twoFactorEmailSendCode: "/auth/2fa/admin/email/send-code",
  twoFactorEmailConfirm: "/auth/2fa/admin/email/confirm",
  twoFactorSettingsSendCode: "/auth/2fa/admin/settings/send-code",
  twoFactorSettings: "/auth/2fa/admin/settings",
  securitySettings: "/admin/security/settings",
  flaggedAdmins: "/admin/email/flagged-admins",
  securityAudit: (type: "user" | "super-admin", id: number) =>
    `/admin/security/audit/${type}/${id}`,
  resetUserTwoFactor: (id: number) =>
    `/admin/security/users/${id}/reset-two-factor`,
  resetSuperAdminTwoFactor: (id: number) =>
    `/admin/security/super-admins/${id}/reset-two-factor`,
  getMe: "/auth/admin",
  logout: "/auth/admin-logout",
  refreshToken: "/auth/admin-refresh-token",
  consumer: "/admin/consumers",
  consumerDataImports: "/admin/consumers/data-imports",
  consumerDataImportPreview: "/admin/consumers/data-imports/preview",
  checkSubdomain: "/admin/consumers/check-subdomain",
  consumerFeatureOverrides: (id: number) =>
    `/admin/consumers/${id}/feature-overrides`,
  consumerFeatureOverride: (id: number, key: string) =>
    `/admin/consumers/${id}/feature-overrides/${key}`,
  plan: "/admin/plans",
  user: "/admin/users",
  changePassword: "/admin/users/change-password",
  role: "/admin/users/roles",
  adminPermission: "/admin/users/permissions",
  billing: "/admin/billing",
  portfolioSettings: "/admin/portfolio/settings",
  portfolioSolutions: "/admin/portfolio/solutions",
  portfolioFeatures: "/admin/portfolio/features",
  portfolioPricingPlans: "/admin/portfolio/pricing-plans",
  portfolioFaqs: "/admin/portfolio/faqs",
  portfolioTestimonials: "/admin/portfolio/testimonials",
  portfolioDemoProducts: "/admin/portfolio/demo-products",
  portfolioRevalidate: "/admin/portfolio/revalidate",
  portfolioPublishStatus: "/admin/portfolio/publish-status",
  portfolioLeads: "/admin/portfolio/leads",
  portfolioLeadStats: "/admin/portfolio/leads/stats",
  supportTickets: "/admin/support/tickets",
  supportTicketStats: "/admin/support/tickets/stats",
  supportTicket: (id: number) => `/admin/support/tickets/${id}`,
  supportTicketMessages: (id: number) =>
    `/admin/support/tickets/${id}/messages`,
  messagingPrices: "/admin/messaging/prices",
  messagingCaptured: "/admin/messaging/captured",
  messagingCapturedStatus: "/admin/messaging/captured/status",
  messagingCapturedOne: (id: string) => `/admin/messaging/captured/${id}`,
  messagingPrice: (route: string) => `/admin/messaging/prices/${route}`,
  messagingShopPrices: (shopId: number) =>
    `/admin/messaging/shops/${shopId}/prices`,
  messagingShopPrice: (shopId: number, route: string) =>
    `/admin/messaging/shops/${shopId}/prices/${route}`,
  messagingFees: "/admin/messaging/fees",
  messagingFee: (code: string) => `/admin/messaging/fees/${code}`,
  messagingBalance: (shopId: number) =>
    `/admin/messaging/shops/${shopId}/balance`,
  messagingStatement: (shopId: number) =>
    `/admin/messaging/shops/${shopId}/statement`,
  messagingCredits: (shopId: number) =>
    `/admin/messaging/shops/${shopId}/credits`,
  messagingFreeCreditRun: "/admin/messaging/free-credit/run",
  messagingAudit: "/admin/messaging/audit",
  messagingControls: "/admin/messaging/controls",
  messagingWindow: "/admin/messaging/controls/window",
  messagingShopControl: (shopId: number) =>
    `/admin/messaging/shops/${shopId}/control`,
  messagingProviderBalance: "/admin/messaging/provider-balance",
  messagingMasterMonitor: "/admin/messaging/master-monitor",
  messagingMasterMonitorRun: "/admin/messaging/master-monitor/run",
  messagingLedgerVerify: "/admin/messaging/ledger/verify",
  messagingDeliveryRun: "/admin/messaging/delivery/run",
  messagingSenderIds: "/admin/messaging/sender-ids",
  messagingSenderId: (id: number) => `/admin/messaging/sender-ids/${id}`,
  messagingShopSenderIds: (shopId: number) =>
    `/admin/messaging/shops/${shopId}/sender-ids`,
  messagingShopSenderId: (shopId: number, senderId: number) =>
    `/admin/messaging/shops/${shopId}/sender-ids/${senderId}`,
  messagingMaskingRequests: "/admin/messaging/masking-requests",
  messagingMaskingRequest: (id: number) =>
    `/admin/messaging/masking-requests/${id}`,
  messagingMaskingForward: (id: number) =>
    `/admin/messaging/masking-requests/${id}/forward`,
  messagingMaskingApprove: (id: number) =>
    `/admin/messaging/masking-requests/${id}/approve`,
  messagingMaskingReject: (id: number) =>
    `/admin/messaging/masking-requests/${id}/reject`,
  messagingFlagged: "/admin/messaging/flagged",
  messagingFlaggedApprove: (id: string) =>
    `/admin/messaging/flagged/${id}/approve`,
  messagingFlaggedReject: (id: string) =>
    `/admin/messaging/flagged/${id}/reject`,
  messagingKeywords: "/admin/messaging/keywords",
  messagingKeyword: (id: number) => `/admin/messaging/keywords/${id}`,
  messagingMessages: "/admin/messaging/messages",
  messagingStats: "/admin/messaging/stats",
  messagingStatsRollup: "/admin/messaging/stats/rollup",
  backup: "/admin/backup",
  restore: "/admin/restore",
  downloadBillingInvoice: `${baseUrlWithPrefix}/admin/billing/invoice/pdf`,
  downloadBillingHistoryPDF: `${baseUrlWithPrefix}/admin/billing/history/pdf`,
  downloadBillingHistoryExcel: "/admin/billing/history/excel",
};
