import { MemoryRecoveryCodeStore } from '@spinajs/authn-testing';
import { RecoveryCodeStore } from '@spinajs/authn/contracts';

import { STRATEGIES, harnessWith } from './harness.js';

/**
 * Passkeys over the N8a harness: authn-webauthn's PasskeyStrategy, WebAuthnPasskeyService and in-memory stores
 * behind AuthnPasskeyController. The package is imported on the first case, so the suites before this one see no
 * passkey service; what it registers as it loads stays for the rest of the process, with the passkey routes off
 * wherever authn.strategies lists no passkey strategy.
 */

/** The relying party of every case; the kit's authenticator signs for this origin, whatever port the app listens on. */
export const LANE_RP = Object.freeze({ rpId: 'app.example.test', origin: 'https://app.example.test' });

const LANE_CONFIG = { rpId: LANE_RP.rpId, rpName: 'SpinaJS lane', origins: [LANE_RP.origin], userVerification: 'preferred', challengeTtlSeconds: 300, recoveryCodes: 10 };

export const passkeyHarness = harnessWith({
  strategies: [...STRATEGIES, { name: 'passkey', service: 'PasskeyStrategy' }],
  routes: {},
  config: { 'authn.webauthn': LANE_CONFIG },
  async open() {
    const w = await import('@spinajs/authn-webauthn');
    return {
      register(c) {
        c.register(w.MemoryWebAuthnCredentialStore).as(w.WebAuthnCredentialStore);
        c.register(w.MemoryWebAuthnChallengeStore).as(w.WebAuthnChallengeStore);
        c.register(MemoryRecoveryCodeStore).as(RecoveryCodeStore);
      },
      ports: async () => ({}),
    };
  },
});
