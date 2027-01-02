import type { HttpRoutes, WebAuthnPort } from '@spinajs/authn-testing';

import { STRATEGIES, harnessWith } from './harness.js';

/**
 * The harness of harness.ts for A33, with authn-webauthn's PasskeyStrategy, WebAuthnPasskeyService and in-memory stores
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
export const RELYING_PARTY: WebAuthnPort = Object.freeze({ rpId: 'app.example.test', origin: 'https://app.example.test' });

const WEBAUTHN_CONFIG = { rpId: RELYING_PARTY.rpId, rpName: 'SpinaJS test', origins: [RELYING_PARTY.origin], userVerification: 'preferred', challengeTtlSeconds: 300, recoveryCodes: 10 };

export const passkeyHarness = harnessWith({
  strategies: [...STRATEGIES, { name: 'passkey', service: 'PasskeyStrategy' }],
  routes: PASSKEY_ROUTES,
  config: { 'authn.webauthn': WEBAUTHN_CONFIG },
  async open() {
    const w = await import('@spinajs/authn-webauthn');
    return {
      register(c) {
        c.register(w.MemoryWebAuthnCredentialStore).as(w.WebAuthnCredentialStore);
        c.register(w.MemoryWebAuthnChallengeStore).as(w.WebAuthnChallengeStore);
        c.register(w.MemoryWebAuthnRecoveryCodeStore).as(w.WebAuthnRecoveryCodeStore);
      },
      ports: async () => ({ webauthn: RELYING_PARTY }),
    };
  },
});
