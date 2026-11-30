import { useAuthStore } from "../stores/authStore";

/** True when the signed-in user holds the permission (the server checks it again on every call). */
export const useCan = (permission: string): boolean =>
  useAuthStore((s) => s.user?.permissions?.includes(permission) ?? false);
