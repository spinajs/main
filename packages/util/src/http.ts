/**
 * The delay in milliseconds a `Retry-After` header value asks for, in its delta-seconds ( number or numeric string )
 * or HTTP-date form; a list takes its first element. `undefined` when there is no usable value; never negative.
 *
 * @param now - the clock for the HTTP-date form
 */
export function retryAfterMs(header: unknown, now: number = Date.now()): number | undefined {
  if (header === undefined || header === null) return undefined;
  const value: unknown = Array.isArray(header) ? header[0] : header;

  const seconds = typeof value === 'number' ? value : Number(value);
  if (typeof value !== 'boolean' && !Number.isNaN(seconds) && String(value).trim() !== '') {
    return Math.max(0, seconds * 1000);
  }

  const date = Date.parse(String(value));
  return Number.isNaN(date) ? undefined : Math.max(0, date - now);
}

const RETRYABLE_STATUS: readonly number[] = [429, 502, 503, 504];

/**
 * Whether a failed HTTP call is worth repeating: no response at all ( `status` `undefined`: network, timeout or DNS
 * failure ), or a rate limit or transient gateway status.
 *
 * @param statuses - the retryable statuses, default `429`, `502`, `503`, `504`
 */
export function isRetryableHttpStatus(status: number | undefined, statuses: readonly number[] = RETRYABLE_STATUS): boolean {
  return status === undefined || statuses.includes(status);
}

/**
 * The body of a fetch response as UTF-8 text, read at most `maxBytes`; an empty string for a response without body.
 * Past the cap the stream is cancelled and the error `onOverflow` builds is thrown.
 */
export async function readCappedText(response: { readonly body: ReadableStream<Uint8Array> | null }, maxBytes: number, onOverflow: () => Error): Promise<string> {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw onOverflow();
    }
    parts.push(value);
  }
  return Buffer.concat(parts).toString('utf8');
}
