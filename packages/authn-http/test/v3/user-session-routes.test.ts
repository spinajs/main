import 'mocha';
import { expect } from 'chai';
import { Forbidden } from '@spinajs/exceptions';
import type { IController, Request } from '@spinajs/http';

// The request-context augmentation that the controllers compile against.
import '../../src/api.js';
import { AuthnKeysController } from '../../src/v3/controllers/AuthnKeysController.js';
import { AuthnPasskeyController } from '../../src/v3/controllers/AuthnPasskeyController.js';
import { callRoute, withParams } from '../support/route-call.js';

const KEY = { jwk: { kty: 'OKP' }, proof: { challengeId: 'c', signature: 's' } };
const PASSKEY = { challengeId: 'c', response: { id: 'a', type: 'public-key', response: {} } };

const ROUTES: readonly { controller: new () => IController; method: string; body?: object }[] = [
  { controller: AuthnKeysController, method: 'list' },
  { controller: AuthnKeysController, method: 'register', body: KEY },
  { controller: AuthnKeysController, method: 'revoke' },
  { controller: AuthnPasskeyController, method: 'options' },
  { controller: AuthnPasskeyController, method: 'register', body: PASSKEY },
  { controller: AuthnPasskeyController, method: 'list' },
  { controller: AuthnPasskeyController, method: 'remove' },
];

describe('the routes that manage the keys and passkeys of a user', () => {
  for (const { controller, method, body } of ROUTES) {
    it(`${controller.name}.${method} refuses the session of a service with session_required`, async () => {
      const facts = { method: 'password', strategy: 'local', assurance: 'aal1', mfa: [], authenticatedAt: new Date(), sessionHandle: 'hashed' };
      const session = { handle: { id: 'session-id', state: 'active' }, identity: { type: 'service', id: 'svc' }, facts };
      const req = { body, headers: {}, storage: { AuthnSession: session } } as unknown as Request;
      const refusal = await callRoute(new controller(), method, withParams(req, { kid: 'k-1', id: 'a' })).catch((err: unknown) => err);
      expect(refusal).to.be.instanceOf(Forbidden);
      expect(refusal).to.include({ error: 'session_required' });
    });
  }
});
