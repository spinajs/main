export interface GraphErrorBody {
  readonly error?: { readonly code?: unknown } | null;
}

/** The codes of a transport, not of Graph: nobody answered, so nobody refused. */
export const TRANSPORT_FAILURES: ReadonlyMap<string, string> = new Map([
  ['timeout', 'Microsoft 365 did not answer in time'],
  ['connectionFailed', 'the connection to Microsoft 365 failed'],
]);

/**
 * Graph's `error.code` when it is a plain word, and not one that says the transport got no answer. Its `error.message`
 * is never read: it can name paths and people.
 */
export function errorCode(body: GraphErrorBody | null | undefined): string | undefined {
  const code = body?.error?.code;
  return typeof code === 'string' && /^[A-Za-z0-9_.-]{1,64}$/.test(code) && !TRANSPORT_FAILURES.has(code) ? code : undefined;
}
