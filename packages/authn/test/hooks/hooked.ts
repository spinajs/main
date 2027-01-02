import assert from 'node:assert/strict';
import sinon from 'sinon';
import { ALICE, FakeStrategy, IP_A, fakeSeedPort, pw } from '@spinajs/authn-testing';
import type { KitUser } from '@spinajs/authn-testing';
import type { ActionHook } from '@spinajs/hooks';
import { disposeTestApps } from '@spinajs/testing';

import type { AuthenticationResult, AuthnContext, AuthnEvent, AuthnThrottle, IdentityRef, SessionHandle, ThrottleFlow } from '../../src/index.js';
import { buildCore } from '../behaviour/harness.js';
import type { CoreOptions, CoreParts } from '../behaviour/harness.js';

/** What a wrong password or a wrong code answers. */
export const INVALID = { status: 'failure', reason: 'invalid_credentials' };

type Success = Extract<AuthenticationResult, { status: 'success' }>;

export interface Hooked extends CoreParts {
  readonly attempts: sinon.SinonSpy<Parameters<AuthnThrottle['attempt']>>;
  readonly succeeds: sinon.SinonSpy<Parameters<AuthnThrottle['succeed']>>;
}

/** Starts the services of the harness with `hooks`; the case's stubs and container go after it. */
export function useHooked(): (hooks: readonly ActionHook[], opts?: CoreOptions) => Promise<Hooked> {
  afterEach(async () => {
    sinon.restore();
    await disposeTestApps();
  });

  return async (hooks, opts = {}) => {
    const parts = await buildCore({}, { hooks, ...opts });
    return { ...parts, attempts: sinon.spy(parts.throttle, 'attempt'), succeeds: sinon.spy(parts.throttle, 'succeed') };
  };
}

export const ctx = (over: Partial<AuthnContext> = {}): AuthnContext => ({ now: new Date(), ip: IP_A, purpose: 'login', ...over });

export const seed = (p: CoreParts, u: KitUser = ALICE): Promise<IdentityRef> => fakeSeedPort(p.identities, p.passwords).user({ login: u.login, email: u.login, password: u.password });

export const login = (p: CoreParts): Promise<AuthenticationResult> => p.service.authenticate(pw(ALICE.login, ALICE.password), ctx());

export function success(r: AuthenticationResult): Success {
  assert.strictEqual(r.status, 'success', JSON.stringify(r));
  return r;
}

/** Alice logged in with the password: an active aal1 session. */
export async function aliceSession(p: CoreParts): Promise<{ a: IdentityRef; session: SessionHandle }> {
  const a = await seed(p);
  return { a, session: success(await login(p)).session! };
}

/** Alice, enrolled in the kit step, after the password. */
export async function pendingAlice(p: CoreParts): Promise<{ a: IdentityRef; pending: SessionHandle }> {
  const a = await seed(p);
  p.step.enrol(a);
  const r = await login(p);
  assert.strictEqual(r.status, 'mfa_required', JSON.stringify(r));
  return { a, pending: r.pending };
}

export const failuresOf = (p: CoreParts, type: AuthnEvent['type']): AuthnEvent[] => p.events.ofType(type).filter((e) => e.outcome === 'failure');
export const reasonsOf = (p: CoreParts, type: AuthnEvent['type']): (string | undefined)[] => failuresOf(p, type).map((e) => e.reason);

/** How often the flow was counted, or given back. */
export const countOf = (calls: Hooked['attempts'] | Hooked['succeeds'], flow: ThrottleFlow): number => calls.args.filter((args) => args[1] === flow).length;

/** Every key the throttle was asked to count, as `kind=value`. */
export const keysOf = (p: Hooked): string[] => p.attempts.args.flatMap(([keys]) => keys.map((k) => `${k.kind}=${k.value}`));

/** How many credentials the strategies verified. */
export const verifyCalls = (p: CoreParts): number => p.strategies.reduce((n, s) => n + (s.instance instanceof FakeStrategy ? s.instance.verifyCalls.length : 0), 0);
