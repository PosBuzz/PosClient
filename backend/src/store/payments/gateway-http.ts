import { Injectable } from '@nestjs/common';
import { GatewayError, GatewayHttp } from './gateway-adapter';

const TIMEOUT_MS = 10_000;

/**
 * The real outbound calls. Nothing is logged here: a request carries credentials and an answer can carry customer details.
 * Every failure becomes a `GatewayError` in plain words; a gateway's raw text is never passed on.
 */
@Injectable()
export class FetchGatewayHttp implements GatewayHttp {
  async request(input: Parameters<GatewayHttp['request']>[0]) {
    const url = new URL(input.url);
    for (const [key, value] of Object.entries(input.query ?? {})) {
      url.searchParams.set(key, value);
    }
    const headers: Record<string, string> = {
      accept: 'application/json',
      ...input.headers,
    };
    let body: string | undefined;
    if (input.form) {
      headers['content-type'] = 'application/x-www-form-urlencoded';
      body = new URLSearchParams(input.form).toString();
    } else if (input.json !== undefined) {
      headers['content-type'] = 'application/json';
      body = JSON.stringify(input.json);
    }
    try {
      const response = await fetch(url, {
        method: input.method,
        headers,
        body,
        redirect: 'manual',
        signal: AbortSignal.timeout(input.timeoutMs ?? TIMEOUT_MS),
      });
      if (response.status >= 500) {
        throw new GatewayError(
          'The payment gateway did not answer. Please try again in a moment.',
          true,
        );
      }
      const text = await response.text();
      let parsed: unknown = {};
      try {
        parsed = text ? JSON.parse(text) : {};
      } catch {
        if (response.ok) {
          throw new GatewayError(
            'The payment gateway gave an answer we could not read.',
            true,
          );
        }
      }
      const object =
        parsed && typeof parsed === 'object' && !Array.isArray(parsed)
          ? (parsed as Record<string, unknown>)
          : { value: parsed };
      return { status: response.status, body: object };
    } catch (error) {
      if (error instanceof GatewayError) throw error;
      throw new GatewayError(
        'The payment gateway did not answer. Please try again in a moment.',
        true,
      );
    }
  }
}
