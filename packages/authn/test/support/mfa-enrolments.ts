import { MfaEnrolments } from '../../src/index.js';
import type { IdentityRef } from '../../src/index.js';

/** Confirmed steps by identity id, as a store would report them. */
export class FakeMfaEnrolments extends MfaEnrolments {
  constructor(public confirmed: Readonly<Record<string, readonly string[]>> = {}) {
    super();
  }

  async stepsOf(id: IdentityRef): Promise<readonly string[]> {
    return this.confirmed[id.id] ?? [];
  }

  async stepNames(): Promise<readonly string[]> {
    return [...new Set(Object.values(this.confirmed).flat())];
  }
}
