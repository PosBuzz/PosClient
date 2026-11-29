import { createHash } from 'node:crypto';

/**
 * Cloudinary signed uploads (https://cloudinary.com/documentation/authentication_signatures):
 * take every field of the upload POST except `file`, `cloud_name`, `resource_type` and `api_key`, write each as
 * `name=value`, sort by name, join with `&`, append the API secret with no separator and hash the result.
 * SHA-1 is Cloudinary's default; SHA-256 is accepted too. The hex digest is the `signature` the browser sends along
 * with the same fields. Pure, so the signature of a given set of fields is the same on every call.
 */
export type SignableParams = Record<string, string | number | boolean>;

export function stringToSign(params: SignableParams): string {
  return Object.keys(params)
    .filter((key) => params[key] !== undefined && params[key] !== '')
    .sort()
    .map((key) => `${key}=${String(params[key])}`)
    .join('&');
}

export function signCloudinaryParams(
  params: SignableParams,
  apiSecret: string,
  algorithm: 'sha1' | 'sha256' = 'sha1',
): string {
  return createHash(algorithm)
    .update(`${stringToSign(params)}${apiSecret}`)
    .digest('hex');
}
