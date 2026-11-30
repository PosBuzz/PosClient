const apiBaseUrl = String(import.meta.env.VITE_API_BASE_URL || "").replace(
  /\/+$/,
  "",
);
export const baseUrlWithPrefix = /\/api\/v1$/.test(apiBaseUrl)
  ? apiBaseUrl
  : `${apiBaseUrl}/api/v1`;
export const endpoints = {
  csrfToken: "/auth/csrf-token",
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
  backup: "/admin/backup",
  restore: "/admin/restore",
  downloadBillingInvoice: `${baseUrlWithPrefix}/admin/billing/invoice/pdf`,
  downloadBillingHistoryPDF: `${baseUrlWithPrefix}/admin/billing/history/pdf`,
  downloadBillingHistoryExcel: "/admin/billing/history/excel",
};
