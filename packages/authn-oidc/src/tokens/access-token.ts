import { inspect } from 'node:util';

/** A provider access token for one call; keep it in a local variable, never in state that outlives the call (PL1). */
export class ProviderAccessToken {
  readonly #token: string;

  constructor(
    token: string,
    readonly provider: string,
    readonly scopes: readonly string[],
    readonly expiresAt: Date | null,
    /** The stored row's version this token was read at; null for a token that is not stored (On-Behalf-Of). */
    readonly version: number | null = null,
  ) {
    this.#token = token;
  }

  get token(): string {
    return this.#token;
  }

  toJSON(): { provider: string; scopes: readonly string[]; expiresAt: Date | null } {
    return { provider: this.provider, scopes: this.scopes, expiresAt: this.expiresAt };
  }

  [inspect.custom](): string {
    return `ProviderAccessToken { provider: ${JSON.stringify(this.provider)}, token: [redacted] }`;
  }
}
