/** Contract C7 placeholder until the owner names the docs domain (dh D1); never shipped to users. */
export const PLACEHOLDER_SITE_ORIGIN = 'https://docs.example.com';

// The docs site's production origin: the one place to change when the domain moves (dh-05).
// Typed as string so comparisons against it are not folded to a literal by the linter.
export const DEFAULT_SITE_ORIGIN: string = PLACEHOLDER_SITE_ORIGIN;

const ORIGIN_SHAPE = /^https?:\/\/[^/?#\s]+$/;

export function normalizeOrigin(value: string): string {
  const origin = value.trim().replace(/\/+$/, '');
  if (!ORIGIN_SHAPE.test(origin)) throw new Error(`A site origin is scheme and host only (https://host[:port]); got "${value}"`);
  return origin;
}

export function isPlaceholderOrigin(origin: string): boolean {
  const host = new URL(origin).hostname;
  return host === 'example.com' || host.endsWith('.example.com');
}

export function isWorkersDevOrigin(origin: string): boolean {
  return new URL(origin).hostname.endsWith('.workers.dev');
}

export interface PublicOriginOptions {
  /** workers.dev is production until the custom domain (dh D1 B); a published npm package must not keep it. */
  allowWorkersDev?: boolean;
}

export function assertPublicOrigin(value: string | undefined, options: PublicOriginOptions = {}): string {
  if (value === undefined || value.trim() === '') throw new Error('DOCS_SITE_ORIGIN is not set; set it to the public origin of the docs site');
  const origin = normalizeOrigin(value);
  if (!origin.startsWith('https://')) throw new Error(`${origin} is not https; the public docs origin must use https`);
  if (isPlaceholderOrigin(origin)) throw new Error(`${origin} is the placeholder origin; set DOCS_SITE_ORIGIN to the docs site's public origin`);
  if (isWorkersDevOrigin(origin) && options.allowWorkersDev !== true) {
    throw new Error(`${origin} is a workers.dev address that stops working once the custom domain replaces it; allow it explicitly to use it`);
  }
  return origin;
}
