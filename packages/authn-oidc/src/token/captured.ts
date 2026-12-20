import { inspect } from 'node:util';
import type { OidcTokenSet } from './exchange.js';

/** A flow's token set on its way from the callback to ProviderTokenStore; never serialised (PL1). */
export class CapturedTokenSet {
  constructor(
    readonly set: OidcTokenSet,
    readonly subject: string,
  ) {}

  toJSON(): { redacted: true } {
    return { redacted: true };
  }

  [inspect.custom](): string {
    return 'CapturedTokenSet [redacted]';
  }
}
