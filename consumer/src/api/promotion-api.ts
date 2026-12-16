import { deleteApi, get, patch, post } from "./crud-api";
import { endpoints } from "./endpoints";
import {
  Promotion,
  PromotionOptionsResponse,
  PromotionPayload,
} from "../types/promotion.types";

export const promotionApi = {
  getPromotions: async (): Promise<Promotion[]> => {
    return await get(endpoints.getPromotions);
  },

  getPromotion: async (id: number): Promise<Promotion> => {
    return await get(endpoints.getPromotion(id));
  },

  createPromotion: async (payload: PromotionPayload): Promise<Promotion> => {
    return await post(endpoints.createPromotion, payload);
  },

  updatePromotion: async (
    id: number,
    payload: Partial<PromotionPayload>,
  ): Promise<Promotion> => {
    return await patch(endpoints.updatePromotion(id), payload);
  },

  deletePromotion: async (id: number) => {
    return await deleteApi(endpoints.deletePromotion(id));
  },

  /** Id and name of every promotion, for the pickers of Messaging (needs View campaigns, not View promotions) */
  getChoices: async (): Promise<
    Array<{ id: number; name: string; is_active: boolean }>
  > => {
    return await get(endpoints.promotionChoices);
  },

  getOptions: async (): Promise<PromotionOptionsResponse> => {
    return await get(endpoints.promotionOptions);
  },

  getActivePromotions: async (branchId?: number): Promise<Promotion[]> => {
    const params = branchId ? { branch_id: branchId } : undefined;
    return await get(endpoints.activePromotions, params);
  },
};
