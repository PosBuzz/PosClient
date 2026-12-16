/** The visitor's host, from the `Host` header our reverse proxy passes through (`X-Forwarded-Host` is never read). */
const LABEL = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

export interface VisitorHost {
  /** Lowercase, no port: what is signed and what finds the shop */
  host: string;
  port: string | null;
}

/** The same canonical form as the backend (`store-host.ts`); null for anything that cannot be a shop address */
export function parseHost(raw: string | null | undefined): VisitorHost | null {
  if (!raw) return null;
  let host = raw.trim().toLowerCase();
  let port: string | null = null;
  const colon = host.lastIndexOf(':');
  if (colon !== -1) {
    port = host.slice(colon + 1);
    if (!/^[0-9]{1,5}$/.test(port)) return null;
    host = host.slice(0, colon);
  }
  if (host.endsWith('.')) host = host.slice(0, -1);
  if (!host || host.length > 253) return null;
  const labels = host.split('.');
  if (!labels.every((label) => LABEL.test(label))) return null;
  if (labels.length === 4 && labels.every((label) => /^[0-9]+$/.test(label))) return null;
  return { host, port };
}

const isLocal = (host: string) => host === 'localhost' || host.endsWith('.localhost');

/**
 * The public origin of a shop host: https without a port on real domains (TLS ends before us), http with the visitor's
 * port on `*.localhost` for development.
 */
export function originOf(host: string, port: string | null): string {
  if (!isLocal(host)) return `https://${host}`;
  return `http://${host}${port && port !== '80' ? `:${port}` : ''}`;
}
