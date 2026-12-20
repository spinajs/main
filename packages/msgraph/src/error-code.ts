export interface GraphErrorBody {
  readonly error?: { readonly code?: unknown } | null;
}

/** Graph's `error.code` when it is a plain word. Its `error.message` is never read: it can name paths and people. */
export function errorCode(body: GraphErrorBody | null | undefined): string | undefined {
  const code = body?.error?.code;
  return typeof code === 'string' && /^[A-Za-z0-9_.-]{1,64}$/.test(code) ? code : undefined;
}
