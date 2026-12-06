/** Header names every transport writes and reads the same way. `traceparent` and `tracestate` are reserved for tracing; `x-spinajs-tenant` is written and read by a `QueueMessageHook`. */
export const QueueHeaders = { MessageId: 'x-spinajs-message-id', RetryCount: 'x-retry-count', Error: 'x-error', OriginalDestination: 'x-original-destination', TraceParent: 'traceparent', TraceState: 'tracestate', Tenant: 'x-spinajs-tenant', ForcedCount: 'x-forced-count' } as const;

export type QueueHeaderName = (typeof QueueHeaders)[keyof typeof QueueHeaders];

const STANDARD_HEADERS: readonly string[] = Object.values(QueueHeaders);

/** The standard headers present in a broker's raw headers, as strings; broker-owned and unknown headers are left out. */
export function readQueueHeaders(raw: Record<string, unknown> | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  for (const name of STANDARD_HEADERS) {
    const value = raw?.[name];
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
      result[name] = String(value);
    }
  }
  return result;
}

const TRANSPORT_HEADERS: readonly string[] = [QueueHeaders.RetryCount, QueueHeaders.ForcedCount, QueueHeaders.Error, QueueHeaders.OriginalDestination];

/** `headers` without the ones a transport writes itself, so a received message emitted again does not carry them. */
export function withoutTransportHeaders(headers: Record<string, string> | undefined): Record<string, string> {
  return Object.fromEntries(Object.entries(headers ?? {}).filter(([name]) => !TRANSPORT_HEADERS.includes(name)));
}
