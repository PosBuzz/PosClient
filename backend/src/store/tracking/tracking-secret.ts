import { openSecret, sealSecret } from '../payments/secret-box';

/** The sealed Conversions API token is bound to its shop: a value copied to another shop's row does not open */
const aad = (consumerId: number) => `tracking:${consumerId}:meta-capi`;

export const sealCapiToken = (token: string, key: string, consumerId: number) =>
  sealSecret(token, key, aad(consumerId));

export const openCapiToken = (
  sealed: string,
  key: string,
  consumerId: number,
) => openSecret(sealed, key, aad(consumerId));
