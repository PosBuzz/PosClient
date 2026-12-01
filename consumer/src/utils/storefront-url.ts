/**
 * Where a shop's website opens. Real addresses are https without a port (TLS ends in front of the storefront); on
 * `*.localhost` it is the storefront's development server.
 */
export function storefrontOrigin(
  host: string,
  devPort: string = import.meta.env.VITE_STOREFRONT_PORT || "3003",
): string {
  return host === "localhost" || host.endsWith(".localhost")
    ? `http://${host}:${devPort}`
    : `https://${host}`;
}
