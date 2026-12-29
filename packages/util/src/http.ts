import { loggableReason } from './loggable-endpoint.js';
import { asPlainObject } from './object.js';
import { BackoffType } from './resilience/core.js';
import { ResiliencePipeline, ResiliencePipelineBuilder } from './resilience/pipeline.js';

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

const responseOf = (error: unknown): Record<string, unknown> | undefined => asPlainObject(asPlainObject(error)?.response);

function statusOf(error: unknown): number | undefined {
  const status = responseOf(error)?.status;
  return typeof status === 'number' ? status : undefined;
}

const MAX_PUSH_DELAY_MS = 5000;

/**
 * The retry policy of a background push over HTTP ( log batches, telemetry ): 5 retries, exponential from 1 s to 5 s with
 * jitter, or as long as `Retry-After` asks, at most 5 s. Only errors {@link isRetryableHttpStatus} accepts are retried.
 * The operation must reject with an error that has `response.status` and `response.headers`, as axios does.
 */
export function httpPushRetry(): ResiliencePipeline<void> {
  return new ResiliencePipelineBuilder<void>()
    .addRetry({
      MaxRetryAttempts: 5,
      Delay: 1000,
      MaxDelay: MAX_PUSH_DELAY_MS,
      BackoffType: BackoffType.Exponential,
      UseJitter: true,
      ShouldHandle: ({ Error: error }) => error !== undefined && isRetryableHttpStatus(statusOf(error)),
      DelayGenerator: ({ Outcome }) => {
        const ms = retryAfterMs(asPlainObject(responseOf(Outcome.Error)?.headers)?.['retry-after']);
        // MaxDelay does not cap a generated delay
        return ms === undefined ? undefined : Math.min(ms, MAX_PUSH_DELAY_MS);
      },
    })
    .build();
}

export interface ILoggableHttpError {
  name: string;
  message: string;
  code?: string;
  status?: number;
}

/**
 * What a failed HTTP call may hand to a log: not the error itself, whose request configuration holds the endpoint and the
 * headers. The message is redacted as by {@link loggableReason}.
 */
export function loggableHttpError(error: unknown, endpoint: string): ILoggableHttpError {
  const isError = error instanceof Error;
  const code = asPlainObject(error)?.code;
  const status = statusOf(error);
  return {
    name: isError ? error.name : 'Error',
    message: loggableReason(isError ? error.message : String(error), endpoint),
    ...(typeof code === 'string' && { code }),
    ...(status !== undefined && { status }),
  };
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
