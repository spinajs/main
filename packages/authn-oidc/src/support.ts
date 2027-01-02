import { oidcSubjectField } from '@spinajs/authn/schemas';
import { _custom, _is_string, _non_empty, _try_check_arg, isNonEmptyString } from '@spinajs/util';

import type { OidcSecretRef } from './contracts.js';

/** The longest text taken from a claim: the width of the `authn_identity` columns. */
export const MAX_CLAIM_LENGTH = oidcSubjectField.maxLength;

export const isClaimText = (v: unknown): v is string => isNonEmptyString(v) && v.length <= MAX_CLAIM_LENGTH;

export interface UrlRules {
  /** http allowed too (development and test). */
  readonly relaxed: boolean;
  readonly query?: boolean;
}

/**
 * The URL when `value` is an absolute https (or, relaxed, http) URL without credentials or fragment; else null.
 * Control characters, spaces and backslashes are refused before parsing, because the WHATWG parser silently drops or
 * rewrites them, and callers use the raw string.
 */
export function checkedUrl(value: unknown, rules: UrlRules): URL | null {
  const [ok, text] = _try_check_arg(_is_string(_non_empty(), _custom((s: string) => !/[\x00-\x20\x7f\\]/.test(s))))(value, 'value');
  if (!ok) {
    return null;
  }
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  const schemeOk = url.protocol === 'https:' || (rules.relaxed && url.protocol === 'http:');
  if (!schemeOk || url.username !== '' || url.password !== '' || text.includes('#') || (!rules.query && text.includes('?'))) {
    return null;
  }
  return url;
}

/** The secret stays readable, but JSON and util.inspect show it redacted, so a dump of the options never leaks it. */
export function redacted(secret: string): OidcSecretRef {
  const ref = { secret };
  const hidden = { secret: '[redacted]' };
  Object.defineProperty(ref, 'toJSON', { value: () => hidden, enumerable: false });
  Object.defineProperty(ref, Symbol.for('nodejs.util.inspect.custom'), { value: () => hidden, enumerable: false });
  return ref;
}
