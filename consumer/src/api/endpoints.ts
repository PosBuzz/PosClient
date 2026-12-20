export const endpoints = {
  validateSubdomain: "/public/subdomain/validate",
  csrfToken: "/auth/csrf-token",
  login: "/auth/login-user",
  twoFactorVerify: "/auth/2fa/verify",
  twoFactorResend: "/auth/2fa/resend",
  twoFactorStatus: "/auth/2fa/client/status",
  twoFactorEmailSendCode: "/auth/2fa/client/email/send-code",
  twoFactorEmailConfirm: "/auth/2fa/client/email/confirm",
  twoFactorSettingsSendCode: "/auth/2fa/client/settings/send-code",
  twoFactorSettings: "/auth/2fa/client/settings",
  getMe: "/auth/client",
  logout: "/auth/client-logout",
  refreshToken: "/auth/client-refresh-token",
  changePassword: "/consumer/change-password",
  updateConsumerProfile: "/consumer/profile/update",
  planPermissions: "/consumer/users/plan-permissions",
  features: "/consumer/features",

  // Messaging (SMS): credit, sender IDs, compliance and the message log
  smsBalance: "/consumer/messaging/sms/balance",
  smsPrices: "/consumer/messaging/sms/prices",
  smsQuote: "/consumer/messaging/sms/quote",
  smsStatement: "/consumer/messaging/sms/statement",
  smsSettings: "/consumer/messaging/sms/settings",
  smsSend: "/consumer/messaging/sms/send",
  smsSenderIds: "/consumer/messaging/sms/sender-ids",
  smsMaskingRequests: "/consumer/messaging/sms/masking-requests",
  smsCancelMaskingRequest: (id: number) =>
    `/consumer/messaging/sms/masking-requests/${id}/cancel`,
  smsOptOuts: "/consumer/messaging/sms/opt-outs",
  smsOptOut: (phone: string) =>
    `/consumer/messaging/sms/opt-outs/${encodeURIComponent(phone)}`,
  smsComplianceSettings: "/consumer/messaging/sms/compliance-settings",
  smsMessages: "/consumer/messaging/sms/messages",
  smsMessage: (id: string) => `/consumer/messaging/sms/messages/${id}`,
  // Digital invoice (PLAN 24): the shop's rules, and "Resend invoice" on a sale
  invoiceSettings: "/consumer/messaging/invoice/settings",

  // Campaigns, audiences, automations, promo codes, templates (Step 7)
  campaigns: "/consumer/campaigns",
  campaignsMeta: "/consumer/campaigns/meta",
  campaignsEstimate: "/consumer/campaigns/estimate",
  campaignsEmailAllowance: "/consumer/campaigns/email-allowance",
  campaign: (id: number) => `/consumer/campaigns/${id}`,
  campaignSend: (id: number) => `/consumer/campaigns/${id}/send`,
  campaignPause: (id: number) => `/consumer/campaigns/${id}/pause`,
  campaignResume: (id: number) => `/consumer/campaigns/${id}/resume`,
  campaignCancel: (id: number) => `/consumer/campaigns/${id}/cancel`,
  campaignTestSend: (id: number) => `/consumer/campaigns/${id}/test-send`,
  campaignRecipients: (id: number) => `/consumer/campaigns/${id}/recipients`,
  campaignReport: (id: number) => `/consumer/campaigns/${id}/report`,
  audiences: "/consumer/audiences",
  audiencePreview: "/consumer/audiences/preview",
  audience: (id: number) => `/consumer/audiences/${id}`,
  automations: "/consumer/automations",
  automation: (id: number) => `/consumer/automations/${id}`,
  automationActivate: (id: number) => `/consumer/automations/${id}/activate`,
  automationPause: (id: number) => `/consumer/automations/${id}/pause`,
  automationReport: (id: number) => `/consumer/automations/${id}/report`,
  promoCodes: "/consumer/promo-codes",
  promoCode: (id: number) => `/consumer/promo-codes/${id}`,
  campaignSettings: "/consumer/campaign-settings",
  campaignSummary: "/consumer/campaign-settings/summary",
  messageTemplates: "/consumer/messaging/templates",
  messageTemplate: (id: number) => `/consumer/messaging/templates/${id}`,
  invoiceResend: (saleId: number) =>
    `/consumer/messaging/invoice/sales/${saleId}/send`,
  smsStats: "/consumer/messaging/sms/stats",
  uploadSignature: "/consumer/uploads/signature",

  // Online Store: settings, products on the website, collections, pictures and the site's content
  storeSettings: "/consumer/store/settings",
  storePublish: "/consumer/store/publish",
  storeUnpublish: "/consumer/store/unpublish",
  storeOnlineBranch: "/consumer/store/online-branch",
  storePayments: "/consumer/store/payments",
  storePaymentGateway: (gateway: string) =>
    `/consumer/store/payments/gateways/${gateway}`,
  storePaymentCredentials: (gateway: string) =>
    `/consumer/store/payments/gateways/${gateway}/credentials`,
  storePaymentTest: (gateway: string) =>
    `/consumer/store/payments/gateways/${gateway}/test`,
  storePaymentRotate: (gateway: string) =>
    `/consumer/store/payments/gateways/${gateway}/rotate-webhook`,
  storePaymentManual: (method: string) =>
    `/consumer/store/payments/manual/${method}`,
  storePaymentSupport: "/consumer/store/payments/support-access",
  storeOrderPayment: (saleId: number) =>
    `/consumer/store/payments/orders/${saleId}`,
  storeOrderCheck: (saleId: number, attemptId: string) =>
    `/consumer/store/payments/orders/${saleId}/attempts/${attemptId}/check`,
  storeOrderVerifyManual: (saleId: number) =>
    `/consumer/store/payments/orders/${saleId}/verify-manual`,
  storeOrderRefund: (saleId: number) =>
    `/consumer/store/payments/orders/${saleId}/refund`,
  storeRefundRetry: (id: number) =>
    `/consumer/store/payments/refunds/${id}/retry`,
  storeBlockedPhones: "/consumer/store/blocked-phones",
  storeOrderMessages: "/consumer/store/order-messages",
  storeBlockedPhone: (id: number) => `/consumer/store/blocked-phones/${id}`,
  storeProducts: "/consumer/store/products",
  storeProduct: (id: number) => `/consumer/store/products/${id}`,
  storeProductsPublish: "/consumer/store/products/publish",
  storeProductsUnpublish: "/consumer/store/products/unpublish",
  storeCollections: "/consumer/store/collections",
  storeCategory: (id: number) => `/consumer/store/collections/categories/${id}`,
  storeTag: (id: number) => `/consumer/store/collections/tags/${id}`,
  storeMedia: "/consumer/store/media",
  storeSite: "/consumer/store/site",
  storeDomains: "/consumer/store/domains",
  storeDomain: (id: number) => `/consumer/store/domains/${id}`,
  storeDomainCheck: (id: number) => `/consumer/store/domains/${id}/check`,
  storeDomainPrimary: (id: number) => `/consumer/store/domains/${id}/primary`,
  storeSeo: "/consumer/store/seo",
  storeTracking: "/consumer/store/tracking",
  storeCampaignReport: "/consumer/store/tracking/campaigns",
  storePreviewLink: "/consumer/store/preview-link",
  storeVersions: "/consumer/store/versions",
  storeRestoreVersion: (id: number) => `/consumer/store/versions/${id}/restore`,
  operationalCosts: "/consumer/operational-costs",
  operationalCost: (id: number) => `/consumer/operational-costs/${id}`,
  businessReportPdf: "/consumer/sales/reports/business/pdf",

  // Support tickets
  supportTickets: "/consumer/support/tickets",
  supportTicket: (id: number) => `/consumer/support/tickets/${id}`,
  supportTicketMessages: (id: number) =>
    `/consumer/support/tickets/${id}/messages`,
  closeSupportTicket: (id: number) => `/consumer/support/tickets/${id}/close`,
  reopenSupportTicket: (id: number) => `/consumer/support/tickets/${id}/reopen`,

  user: "/consumer/users",
  updateUser: (id: number) => `/consumer/users/${id}`,
  deleteUser: (id: number) => `/consumer/users/${id}`,

  role: "/consumer/users/roles",
  updateRole: (id: number) => `/consumer/users/roles/${id}`,
  deleteRole: (id: number) => `/consumer/users/roles/${id}`,

  // Product management
  products: "/consumer/products",
  productLimit: "/consumer/products/limit",
  productCount: "/consumer/products/count",
  getProduct: (id: number) => `/consumer/products/${id}`,
  updateProduct: (id: number) => `/consumer/products/${id}`,
  deleteProduct: (id: number) => `/consumer/products/${id}`,

  // Master data endpoints
  getBrands: "/consumer/brands",
  getCategories: "/consumer/categories",
  getUnits: "/consumer/units",
  getBranches: "/consumer/branches",
  getBranchOptions: "/consumer/branches/options",
  getTags: "/consumer/tags",

  // Create master data
  createBrand: "/consumer/brands",
  createCategory: "/consumer/categories",
  createUnit: "/consumer/units",
  createBranch: "/consumer/branches",
  createTag: "/consumer/tags",

  // Update master data
  updateBrand: (id: number) => `/consumer/brands/${id}`,
  updateCategory: (id: number) => `/consumer/categories/${id}`,
  updateUnit: (id: number) => `/consumer/units/${id}`,
  updateBranch: (id: number) => `/consumer/branches/${id}`,
  updateTag: (id: number) => `/consumer/tags/${id}`,

  // Delete master data
  deleteBrand: (id: number) => `/consumer/brands/${id}`,
  deleteCategory: (id: number) => `/consumer/categories/${id}`,
  deleteUnit: (id: number) => `/consumer/units/${id}`,
  deleteBranch: (id: number) => `/consumer/branches/${id}`,
  deleteTag: (id: number) => `/consumer/tags/${id}`,

  // Vendor management
  getVendors: "/consumer/vendors",
  createVendor: "/consumer/vendors",
  updateVendor: (id: number) => `/consumer/vendors/${id}`,
  deleteVendor: (id: number) => `/consumer/vendors/${id}`,
  getVendorDetails: (id: number) => `/consumer/vendors/${id}/details`,

  // Delivery partners (online-order couriers) and their ledger
  deliveryPartners: "/consumer/delivery-partners",

  // Customer management
  getCustomers: "/consumer/customers",
  getCustomer: (id: number) => `/consumer/customers/${id}`,
  getCustomerSummary: (id: number) => `/consumer/customers/${id}/summary`,
  getCustomerSales: (id: number) => `/consumer/customers/${id}/sales`,
  getCustomerReturns: (id: number) => `/consumer/customers/${id}/returns`,
  getCustomerRewards: (id: number) => `/consumer/customers/${id}/rewards`,
  createCustomer: "/consumer/customers",
  updateCustomer: (id: number) => `/consumer/customers/${id}`,
  deleteCustomer: (id: number) => `/consumer/customers/${id}`,
  searchCustomers: "/consumer/customers/search",

  // Inventory Management
  inventorySummary: "/consumer/inventory/summary",
  inventoryProducts: "/consumer/inventory/products",
  inventoryProductVariants: (productId: number) =>
    `/consumer/inventory/products/${productId}/variants`,

  // Batch Management
  inventoryBatches: "/consumer/inventory/batches",
  inventoryBatch: (id: number) => `/consumer/inventory/batches/${id}`,
  inventoryBatchSales: (id: number) =>
    `/consumer/inventory/batches/${id}/sales`,
  createInventoryBatch: "/consumer/inventory/batches",
  updateInventoryBatch: (id: number) => `/consumer/inventory/batches/${id}`,

  // Transfer Management
  inventoryTransfers: "/consumer/inventory/transfers",
  inventoryTransfer: (id: number) => `/consumer/inventory/transfers/${id}`,
  createInventoryTransfer: "/consumer/inventory/transfers",
  completeInventoryTransfer: (id: number) =>
    `/consumer/inventory/transfers/${id}/complete`,
  inventoryTransferPdf: (id: number, type: string) =>
    `/consumer/inventory/transfers/${id}/pdf?type=${type}`,
  cancelInventoryTransfer: (id: number) =>
    `/consumer/inventory/transfers/${id}/cancel`,
  branchBatches: (branchId: number) =>
    `/consumer/inventory/batches?branch_id=${branchId}`,
  // Adjustment Management
  inventoryAdjustments: "/consumer/inventory/adjustments",
  inventoryAdjustment: (id: number) => `/consumer/inventory/adjustments/${id}`,
  createInventoryAdjustment: "/consumer/inventory/adjustments",
  // New Inventory Views
  inventoryStockByVariant: "/consumer/inventory/stock-by-variant",
  inventoryExpiringBatches: "/consumer/inventory/expiring",
  inventoryVariantStock: (variantId: number) =>
    `/consumer/inventory/variants/${variantId}/stock`,
  inventoryLowStock: "/consumer/inventory/low-stock",
  inventoryMovementHistory: (variantId: number) =>
    `/consumer/inventory/movement-history/${variantId}`,

  // AI Services
  generateDescription: "/ai/auto-description",
  submitFeedback: "/ai/description-feedback",

  // Sales Management
  getSales: "/consumer/sales",
  onlineOrderCancelPreview: (id: number) =>
    `/consumer/sales/online-orders/${id}/cancel-preview`,
  getSale: (id: number) => `/consumer/sales/${id}`,
  getSaleBySaleNumber: (saleNumber: string) =>
    `/consumer/sales/search/${saleNumber}`,
  updateSaleNote: (id: number) => `/consumer/sales/${id}/note`,
  restoreSale: (id: number) => `/consumer/sales/${id}/restore`,
  createSale: "/consumer/sales",
  getSalesStats: "/consumer/sales/stats",
  getProductsForSale: "/consumer/sales/products",
  getProductByBarcode: "/consumer/sales/product-by-barcode",
  // Excel imports
  exportProducts: "/consumer/export/products",
  exportCustomers: "/consumer/export/customers",
  exportInventory: "/consumer/export/inventory",
  importTemplate: (entity: string) => `/consumer/import/${entity}/template`,
  importColumns: (entity: string) => `/consumer/import/${entity}/columns`,
  importPreview: (entity: string) => `/consumer/import/${entity}/preview`,
  import: (entity: string) => `/consumer/import/${entity}`,

  generateSalePaymentReceipt: (id: number, paymentId: number) =>
    `/consumer/sales/receipt/${id}/payment/${paymentId}`,
  generateSaleReceipt: (id: number, type?: string) =>
    type
      ? `/consumer/sales/receipt/${id}?type=${type}`
      : `/consumer/sales/receipt/${id}`,
  getDailyTargetReport: "/consumer/sales/reports/daily-target",
  getUserSalesStats: "/consumer/sales/user-sales-stats",
  getUserSalesDetail: (userId: number) =>
    `/consumer/sales/user-sales-stats/${userId}`,
  getVariantSalesStats: "/consumer/sales/variant-sales-stats",
  getVariantSalesDetail: (variantId: number) =>
    `/consumer/sales/variant-sales-stats/${variantId}`,

  // Dashboard Analytics
  getDashboardAnalytics: "/consumer/dashboard/analytics",

  // Promotions Management
  getPromotions: "/consumer/promotions",
  getPromotion: (id: number) => `/consumer/promotions/${id}`,
  createPromotion: "/consumer/promotions",
  updatePromotion: (id: number) => `/consumer/promotions/${id}`,
  deletePromotion: (id: number) => `/consumer/promotions/${id}`,
  promotionOptions: "/consumer/promotions/options",
  promotionChoices: "/consumer/promotions/choices",
  activePromotions: "/consumer/promotions/active/list",
  promotionSales: (id: number) => `/consumer/promotions/${id}/sales`,

  // Quotation Management
  getQuotations: "/consumer/sales/quotations/list",
  getQuotation: (id: number) => `/consumer/sales/quotations/${id}`,
  createQuotation: "/consumer/sales",
  downloadQuotationPdf: (id: number) => `/consumer/sales/quotations/${id}/pdf`,

  // Returns Management
  getReturns: "/consumer/returns",
  getReturn: (id: number) => `/consumer/returns/${id}`,
  createReturn: "/consumer/returns",
  downloadReturnPdf: (id: number) => `/consumer/returns/${id}/pdf`,

  // Rewards Management
  getRewardsSettings: "/consumer/rewards/settings",
  createRewardsSettings: "/consumer/rewards/settings",
  updateRewardsSettings: "/consumer/rewards/settings",
  getCustomersWithPoints: "/consumer/rewards/customers",
  getCustomerPoints: (id: number) => `/consumer/rewards/customers/${id}/points`,
  redeemCustomerPoints: (id: number) =>
    `/consumer/rewards/customers/${id}/redeem`,
  adjustCustomerPoints: (id: number) =>
    `/consumer/rewards/customers/${id}/adjust`,
  canRedeemPoints: (id: number, points: number) =>
    `/consumer/rewards/customers/${id}/can-redeem/${points}`,
  getRewardsTransactions: "/consumer/rewards/transactions",
  getCustomerTransactions: (id: number) =>
    `/consumer/rewards/customers/${id}/transactions`,
  expirePoints: "/consumer/rewards/expire-points",
  getRedemptionValue: (points: number) =>
    `/consumer/rewards/redemption-value/${points}`,

  // Payments Management
  getPartiallyPaidSales: "/consumer/payments/partial-sales",
  getSaleForPayment: (id: number) => `/consumer/payments/sales/${id}`,
  makePayment: "/consumer/payments/make-payment",
  getSalePayments: (id: number) => `/consumer/payments/sales/${id}/payments`,

  // Purchase Payments Management
  getPurchasePaymentBatches: "/consumer/purchase-payments/batches",
  getBatchForPayment: (id: number) =>
    `/consumer/purchase-payments/batches/${id}`,
  makePurchasePayment: "/consumer/purchase-payments/make-payment",
  getBatchPayments: (id: number) =>
    `/consumer/purchase-payments/batches/${id}/payments`,

  // Product Audit
  getProductAudit: "/consumer/inventory/audit",
  downloadProductAuditPdf: "/consumer/inventory/audit/pdf",

  receiptSettings: "/receipt-settings",
  receiptSettingsByType: (type: string) => `/receipt-settings/by-type/${type}`,
  receiptSettingDefaults: (type: string) =>
    `/receipt-settings/defaults/${type}`,
  receiptSettingPreview: "/receipt-settings/preview",
  receiptSettingAction: (id: number) => `/receipt-settings/${id}`,
  receiptSettingActivate: (id: number) => `/receipt-settings/${id}/activate`,
  receiptSettingDeactivate: (id: number) =>
    `/receipt-settings/${id}/deactivate`,
  receiptSettingCopyToBranch: (id: number, branchId: number) =>
    `/receipt-settings/${id}/copy-to-branch/${branchId}`,
};
