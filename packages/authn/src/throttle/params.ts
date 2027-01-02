import type { ThrottleParams } from '../contracts/throttle.js';

/** `authn.throttle` as the schema delivers it: the limits, plus the service name and the row cap. */
export type ThrottleConfig = ThrottleParams & { readonly service?: string; readonly maxRows: number; readonly ipv6Prefix?: number };

// The cap of explicit params, which never pass the schema; equal to its default (test/boot/config-defaults.test.ts).
export const DEFAULT_THROTTLE_MAX_ROWS = 1_000_000;
