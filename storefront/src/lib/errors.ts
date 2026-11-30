/** Turns an API failure into words for a visitor. Framework text ("Cannot POST …", "Internal server error") is never shown. */
export const GENERIC_ERROR = 'Something went wrong. Please try again.';

const SPEAKABLE = new Set([400, 404, 409, 429]);
const FRAMEWORK = /^cannot (get|post|put|patch|delete|head|options) |exception|internal server error|unexpected token|<|\bat .+:\d+/i;

export function publicMessage(status: number, body: unknown, fallback: string = GENERIC_ERROR): string {
  const message = (body as { message?: unknown } | null)?.message;
  if (!SPEAKABLE.has(status) || typeof message !== 'string') return fallback;
  const text = message.trim();
  return text && text.length <= 200 && !FRAMEWORK.test(text) ? text : fallback;
}
