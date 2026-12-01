import { deleteApi, get, patch, post } from "./crud-api";
import axiosInstance from "./axiosInstance";
import { endpoints } from "./endpoints";
import type {
  BlockedPhone,
  OrderMessageSettings,
  OrderMessageSwitch,
  OrderPaymentSummary,
  PaymentMode,
  PaymentsOverview,
  SiteData,
  SiteDraft,
  SiteVersion,
  StoreCollectionChange,
  StoreCollections,
  StoreDomains,
  StorePreviewLink,
  StoreSeo,
  StoreSeoChange,
  StoreTracking,
  StoreTrackingChange,
  CampaignGrouping,
  CampaignReport,
  StoreProductDetail,
  StoreProductList,
  StoreProductSave,
  StoreSettings,
  StoreSettingsChange,
  UploadedSiteImage,
} from "../types/store.types";
import { uploadToCloudinary } from "../utils/upload";

const put = async (endpoint: string, data: unknown) =>
  (await axiosInstance.put(endpoint, data)).data;

/** The Online Store screens' calls (errors are shown with getErrorMessage by the caller). */
export const storeApi = {
  settings: (): Promise<StoreSettings> => get(endpoints.storeSettings),
  updateSettings: (change: StoreSettingsChange): Promise<StoreSettings> =>
    patch(endpoints.storeSettings, change),
  publishSite: (): Promise<StoreSettings> => post(endpoints.storePublish, {}),
  unpublishSite: (): Promise<StoreSettings> =>
    post(endpoints.storeUnpublish, {}),
  chooseOnlineBranch: (branchId: number): Promise<StoreSettings> =>
    put(endpoints.storeOnlineBranch, { branch_id: branchId }),

  tracking: (): Promise<StoreTracking> => get(endpoints.storeTracking),
  updateTracking: (change: StoreTrackingChange): Promise<StoreTracking> =>
    patch(endpoints.storeTracking, change),
  campaignReport: (query: {
    from: string;
    to: string;
    group_by: CampaignGrouping;
  }): Promise<CampaignReport> => get(endpoints.storeCampaignReport, query),

  payments: (): Promise<PaymentsOverview> => get(endpoints.storePayments),
  updateGateway: (
    gateway: string,
    change: {
      mode?: PaymentMode;
      enabled?: boolean;
      display_name?: string | null;
      instructions?: string | null;
    },
  ): Promise<PaymentsOverview> =>
    patch(endpoints.storePaymentGateway(gateway), change),
  saveCredentials: (
    gateway: string,
    mode: PaymentMode,
    fields: Record<string, string>,
  ): Promise<PaymentsOverview> =>
    put(endpoints.storePaymentCredentials(gateway), { mode, fields }),
  testGateway: (gateway: string): Promise<{ ok: boolean; message: string }> =>
    post(endpoints.storePaymentTest(gateway), {}),
  rotateWebhook: (gateway: string): Promise<PaymentsOverview> =>
    post(endpoints.storePaymentRotate(gateway), {}),
  updateManual: (
    method: "bkash" | "nagad",
    change: {
      enabled?: boolean;
      account_number?: string | null;
      instructions?: string | null;
    },
  ): Promise<PaymentsOverview> =>
    patch(endpoints.storePaymentManual(method), change),
  allowSupport: (hours: number): Promise<PaymentsOverview> =>
    post(endpoints.storePaymentSupport, { hours }),
  stopSupport: (): Promise<PaymentsOverview> =>
    deleteApi(endpoints.storePaymentSupport),
  orderPayment: (saleId: number): Promise<OrderPaymentSummary> =>
    get(endpoints.storeOrderPayment(saleId)),
  verifyManual: (
    saleId: number,
    amount?: number,
  ): Promise<OrderPaymentSummary> =>
    post(endpoints.storeOrderVerifyManual(saleId), { amount }),
  checkPayment: (
    saleId: number,
    attemptId: string,
  ): Promise<
    OrderPaymentSummary & { check: { paid: boolean; message: string } }
  > => post(endpoints.storeOrderCheck(saleId, attemptId), {}),
  refundOrderPayment: (saleId: number, amount: number) =>
    post(endpoints.storeOrderRefund(saleId), { amount }),
  retryRefund: (id: number) => post(endpoints.storeRefundRetry(id), {}),

  domains: (): Promise<StoreDomains> => get(endpoints.storeDomains),
  addDomain: (hostname: string): Promise<StoreDomains> =>
    post(endpoints.storeDomains, { hostname }),
  checkDomain: (id: number): Promise<StoreDomains> =>
    post(endpoints.storeDomainCheck(id), {}),
  makeDomainPrimary: (id: number): Promise<StoreDomains> =>
    put(endpoints.storeDomainPrimary(id), {}),
  removeDomain: (id: number): Promise<StoreDomains> =>
    deleteApi(endpoints.storeDomain(id)),

  seo: (): Promise<StoreSeo> => get(endpoints.storeSeo),
  updateSeo: (change: StoreSeoChange): Promise<StoreSeo> =>
    patch(endpoints.storeSeo, change),
  createPreviewLink: (): Promise<StorePreviewLink> =>
    post(endpoints.storePreviewLink, {}),
  revokePreviewLink: (): Promise<StoreSeo> =>
    deleteApi(endpoints.storePreviewLink),

  orderMessages: (): Promise<OrderMessageSettings> =>
    get(endpoints.storeOrderMessages),
  updateOrderMessages: (
    change: Partial<Record<OrderMessageSwitch, boolean>>,
  ): Promise<OrderMessageSettings> =>
    patch(endpoints.storeOrderMessages, change),

  blockedPhones: (): Promise<BlockedPhone[]> =>
    get(endpoints.storeBlockedPhones),
  blockPhone: (phone: string, reason?: string): Promise<BlockedPhone> =>
    post(endpoints.storeBlockedPhones, { phone, reason }),
  unblockPhone: (id: number): Promise<{ success: boolean }> =>
    deleteApi(endpoints.storeBlockedPhone(id)),

  products: (params: {
    search?: string;
    state?: string;
    page?: number;
    limit?: number;
  }): Promise<StoreProductList> => get(endpoints.storeProducts, params),
  product: (id: number): Promise<StoreProductDetail> =>
    get(endpoints.storeProduct(id)),
  saveProduct: (
    id: number,
    body: StoreProductSave,
  ): Promise<StoreProductDetail> => put(endpoints.storeProduct(id), body),
  publishProducts: (ids: number[]): Promise<{ published: number }> =>
    post(endpoints.storeProductsPublish, { product_ids: ids }),
  unpublishProducts: (ids: number[]): Promise<{ unpublished: number }> =>
    post(endpoints.storeProductsUnpublish, { product_ids: ids }),

  collections: (): Promise<StoreCollections> => get(endpoints.storeCollections),
  saveCategory: (
    id: number,
    change: StoreCollectionChange,
  ): Promise<StoreCollections> => put(endpoints.storeCategory(id), change),
  saveTag: (
    id: number,
    change: StoreCollectionChange,
  ): Promise<StoreCollections> => put(endpoints.storeTag(id), change),

  site: (): Promise<SiteDraft> => get(endpoints.storeSite),
  saveSite: (data: SiteData, baseRevision: string): Promise<SiteDraft> =>
    put(endpoints.storeSite, { data, base_revision: baseRevision }),
  versions: (): Promise<SiteVersion[]> => get(endpoints.storeVersions),
  restoreVersion: (id: number): Promise<SiteDraft> =>
    post(endpoints.storeRestoreVersion(id), {}),

  /** Signed upload to Cloudinary, then the picture is recorded for the shop */
  uploadImage: async (
    file: File,
    kind: "PRODUCT" | "CATEGORY" | "SITE",
  ): Promise<UploadedSiteImage> => {
    const uploaded = await uploadToCloudinary(file, "site_image");
    const { public_id, width, height, bytes, format } = uploaded.data;
    return post(endpoints.storeMedia, {
      public_id,
      width,
      height,
      bytes,
      format,
      kind,
    });
  },
};
