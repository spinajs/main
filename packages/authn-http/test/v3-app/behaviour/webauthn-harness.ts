import { MemoryRecoveryCodeStore } from '@spinajs/authn-testing';
import { RecoveryCodeStore } from '@spinajs/authn/contracts';
import type { HttpRoutes, WebAuthnPort } from '@spinajs/authn-testing';

import { STRATEGIES } from './harness.js';
import type { HarnessLane } from './harness.js';

/**
 * The A33 lane over the N8a harness: authn-webauthn's PasskeyStrategy, WebAuthnPasskeyService and in-memory stores
 * behind AuthnPasskeyController. The package is imported on the first case, so the suites before this one see no
 * passkey service; what it registers as it loads stays for the rest of the process, with the passkey routes off
 * wherever authn.strategies lists no passkey strategy.
 */

export const PASSKEY_ROUTES: Partial<HttpRoutes> = {
  passkeyChallenge: () => ({ method: 'POST', path: '/auth/passkeys/challenge' }),
  passkeyLogin: (body) => ({ method: 'POST', path: '/auth/passkeys/login', body }),
  passkeyOptions: (o) => ({ method: 'POST', path: '/user/passkeys/options', body: { ...o } }),
  passkeyRegister: (body) => ({ method: 'POST', path: '/user/passkeys', body }),
  passkeyList: () => ({ method: 'GET', path: '/user/passkeys' }),
  passkeyDelete: (id) => ({ method: 'DELETE', path: `/user/passkeys/${encodeURIComponent(id)}` }),
};

/** The relying party of every case; the kit's authenticator signs for this origin, whatever port the app listens on. */
export const LANE_RP: WebAuthnPort = Object.freeze({ rpId: 'app.example.test', origin: 'https://app.example.test' });

const LANE_CONFIG = { rpId: LANE_RP.rpId, rpName: 'SpinaJS lane', origins: [LANE_RP.origin], userVerification: 'preferred', challengeTtlSeconds: 300, recoveryCodes: 10 };

let webauthn: typeof import('@spinajs/authn-webauthn') | undefined;

export const webauthnLane: HarnessLane = {
  strategies: [...STRATEGIES, { name: 'passkey', service: 'PasskeyStrategy' }],
  supportedConfig: [],
  routes: PASSKEY_ROUTES,
  config: { 'authn.webauthn': LANE_CONFIG },
  async load() {
    webauthn = await import('@spinajs/authn-webauthn');
  },
  register(c) {
    const w = webauthn!;
    c.register(w.MemoryWebAuthnCredentialStore).as(w.WebAuthnCredentialStore);
    c.register(w.MemoryWebAuthnChallengeStore).as(w.WebAuthnChallengeStore);
    c.register(MemoryRecoveryCodeStore).as(RecoveryCodeStore);
  },
  async ports() {
    return { webauthn: LANE_RP };
  },
};
