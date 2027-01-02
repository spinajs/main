import 'mocha';
import { expect } from 'chai';

import { SYSTEM, UNATTENDED } from '@spinajs/authz';
import type { Principal } from '@spinajs/authz';
import { AuthenticationFailed, Forbidden } from '@spinajs/exceptions';
import type { IRouteCall, IRouteParameter, Request } from '@spinajs/http';

import { UserActorArg } from '../../src/index.js';

const CALL: IRouteCall = { Payload: {} };
const USER: Principal = { type: 'user', id: 'u-1', authenticated: true, source: 'session', attributes: {} };
const AGENT: Principal = { type: 'agent', id: 'agent-1', authenticated: true, source: 'token', attributes: {}, onBehalfOf: USER, delegation: 'inherit' };

/** `@UserActor()`: the signed-in user that an admin command names as its actor. */
describe('users-http v3: @UserActor() route arg', () => {
  const arg = new UserActorArg();
  const extract = (storage: { Principal?: Principal; AuthnPrincipal?: Principal }) => arg.extract(CALL, [], {} as IRouteParameter, { storage } as unknown as Request);
  const refusal = (storage: { Principal?: Principal; AuthnPrincipal?: Principal }) => extract(storage).then(() => undefined, (e: unknown) => e);

  it('gives the principal of a signed-in user', async () => {
    expect((await extract({ Principal: USER, AuthnPrincipal: USER })).Args).to.eq(USER);
  });

  it('gives a user principal that a source of the application resolved', async () => {
    expect((await extract({ Principal: USER })).Args).to.eq(USER);
  });

  const nobody: Array<[string, Principal | undefined]> = [
    ['no principal', undefined],
    ['SYSTEM', SYSTEM],
    ['UNATTENDED', UNATTENDED],
    ['a service', { type: 'service', id: 'svc', authenticated: true, source: 'service', attributes: {} }],
    ['an unauthenticated user', { ...USER, authenticated: false }],
  ];
  for (const [who, principal] of nobody) {
    it(`answers 401 unauthenticated to ${who}, who did not sign in`, async () => {
      expect(await refusal({ Principal: principal })).to.be.instanceOf(AuthenticationFailed).and.include({ error: 'unauthenticated' });
    });
  }

  it('answers 403 to a signed-in principal that is no user: an agent acting for one, a user without an id', async () => {
    for (const principal of [AGENT, { ...USER, id: '' }]) {
      expect(await refusal({ Principal: principal, AuthnPrincipal: principal }), principal.type).to.be.instanceOf(Forbidden);
    }
  });

  it('runs after the checked input and before the password of a fresh login', () => {
    expect(arg.Priority).to.be.within(-19, -1);
  });
});
