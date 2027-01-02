import { AUTHN_CONFIGURATION_SCHEMA } from '@spinajs/authn/schemas';
import { IdentityStore, MfaSecretStore, MfaStep, RecoveryCodeStore } from '@spinajs/authn/contracts';
import { MemoryRecoveryCodeStore } from '@spinajs/authn-testing';
import type { IContainer } from '@spinajs/di';
import { createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';
import { AUTHN_TOTP_CONFIGURATION_SCHEMA } from '../../../src/schema.js';
import { TotpMfaStep } from '../../../src/step/index.js';
import type { TotpOptions } from '../../../src/step/index.js';

export const KEY = '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f';

export interface TotpAppOptions {
  /** Left out, the store that the root container has registered, if any. */
  readonly store?: MfaSecretStore;
  /** Left out, a memory store; `null` leaves the one of the root container, if any. */
  readonly recoveryCodes?: RecoveryCodeStore | null;
  readonly identities?: IdentityStore;
  readonly totp?: Partial<TotpOptions>;
  /** `authn.mfa.encryptionKey`. */
  readonly encryptionKey?: { readonly secret: string | null; readonly previous?: readonly string[] };
  /** More of the `authn` section. */
  readonly authn?: Record<string, unknown>;
  /** Sections beside `authn`. */
  readonly config?: Record<string, unknown>;
  /** Default `child`. */
  readonly scope?: 'root' | 'child';
  readonly register?: (container: IContainer) => void;
}

/** An app whose only MFA step is the real TotpMfaStep; `disposeTestApps()` ends it. */
export function totpApp({ store, recoveryCodes = new MemoryRecoveryCodeStore(), identities, totp = {}, encryptionKey = { secret: KEY }, authn = {}, config = {}, scope = 'child', register }: TotpAppOptions = {}): Promise<TestApp> {
  return createTestApp({
    scope,
    bootstrap: false,
    schemas: [AUTHN_CONFIGURATION_SCHEMA, AUTHN_TOTP_CONFIGURATION_SCHEMA],
    config: { ...config, authn: { ...authn, mfa: { totp, encryptionKey } } },
    register: (container) => {
      container.register(TotpMfaStep).as(MfaStep);
      if (store) container.register(() => store).as(MfaSecretStore);
      if (recoveryCodes) container.register(() => recoveryCodes).as(RecoveryCodeStore);
      if (identities) container.register(() => identities).as(IdentityStore);
      register?.(container);
    },
  });
}

/** The TotpMfaStep of an app of its own. */
export async function totpStep(options: TotpAppOptions = {}): Promise<TotpMfaStep> {
  return (await totpApp(options)).resolve(TotpMfaStep);
}
