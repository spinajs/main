import { createHmac } from 'node:crypto';
import { InvalidArgument } from '@spinajs/exceptions';

export const WEBHOOK_SIGNATURE_HEADER = 'Spinajs-Signature';

/** `t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<body>">`. */
export function signWebhook(secret: string, body: string, now: Date | number = Date.now()): string {
  if (typeof secret !== 'string' || secret === '') throw new InvalidArgument('webhook secret must be a non-empty string', 'secret');
  const t = Math.floor(Number(now) / 1000);
  return `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${body}`).digest('hex')}`;
}

/**
 * POSTs a JSON `body`, signed, and follows no redirect. Throws on a network error or after `timeoutMs`;
 * the message of that error can repeat the URL, so log its class only.
 */
export async function postSignedWebhook(target: { readonly url: string; readonly secret: string; readonly timeoutMs: number }, body: string): Promise<{ ok: boolean; status: number }> {
  const response = await fetch(target.url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', [WEBHOOK_SIGNATURE_HEADER]: signWebhook(target.secret, body) },
    body,
    redirect: 'manual',
    signal: AbortSignal.timeout(target.timeoutMs),
  });
  await response.body?.cancel();
  return { ok: response.ok, status: response.status };
}

/** The origin of a webhook URL for logs, whose path and query may carry a token; `invalid-url` for a text that is no URL. */
export function webhookOrigin(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return 'invalid-url';
  }
}
