import { inspect } from 'node:util';
import type { OidcTokenSet } from './exchange.js';

/** A flow's token set on its way from the callback to ProviderTokenStore; never serialised (PL1). */
export class CapturedTokenSet {
  // Private, so a spread, Object.entries or structuredClone of the capture carries no token.
  readonly #set: OidcTokenSet;

  constructor(
    set: OidcTokenSet,
    readonly subject: string,
  ) {
    this.#set = set;
  }

  get set(): OidcTokenSet {
    return this.#set;
  }

  toJSON(): { redacted: true } {
    return { redacted: true };
  }

  [inspect.custom](): string {
    return 'CapturedTokenSet [redacted]';
  }
}
