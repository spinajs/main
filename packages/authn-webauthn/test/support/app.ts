import type { IContainer } from '@spinajs/di';
import '@spinajs/log';
import { createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';

import { WebAuthnChallengeStore } from '../../src/challenge.js';
import { WebAuthnCredentialStore } from '../../src/contracts.js';
import type { WebAuthnOptions } from '../../src/options.js';
import { MemoryWebAuthnRecoveryCodeStore, WebAuthnRecoveryCodeStore } from '../../src/step/index.js';
import { MemoryWebAuthnChallengeStore, MemoryWebAuthnCredentialStore } from '../../src/store/index.js';
import { webauthnOptions } from './fixtures.js';

/** An app on the memory stores; `register` adds the fakes of a test. */
export function webauthnApp(over: Partial<WebAuthnOptions> = {}, register?: (container: IContainer) => void): Promise<TestApp> {
  return createTestApp({
    scope: 'child',
    config: {
      logger: { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'trace', target: 'Empty' }] },
      authn: { webauthn: webauthnOptions(over) },
    },
    register: (container) => {
      container.register(MemoryWebAuthnCredentialStore).as(WebAuthnCredentialStore);
      container.register(MemoryWebAuthnChallengeStore).as(WebAuthnChallengeStore);
      container.register(MemoryWebAuthnRecoveryCodeStore).as(WebAuthnRecoveryCodeStore);
      register?.(container);
    },
  });
}
