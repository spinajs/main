import assert from 'node:assert/strict';
import sinon from 'sinon';
import { ALICE, FakeStrategy, IP_A, fakeSeedPort, pw } from '@spinajs/authn-testing';
import type { ConfigOverrides, KitUser } from '@spinajs/authn-testing';
import { disposeTestApps } from '@spinajs/testing';

import type { AuthenticationResult, AuthnContext, AuthnEvent, AuthnThrottle, Credentials, IdentityRef, IdentityStatus, SessionHandle, StrategyOutcome, ThrottleFlow, ThrottleKey } from '../../src/index.js';
import { buildCore } from '../behaviour/harness.js';
import type { CoreOptions, CoreParts, StrategySpec } from '../behaviour/harness.js';

/** What a wrong password or a wrong code answers. */
export const INVALID = { status: 'failure', reason: 'invalid_credentials' };

type Success = Extract<AuthenticationResult, { status: 'success' }>;
type Failure = Extract<AuthenticationResult, { status: 'failure' }>;

/** The services of the harness, with a spy on each call that counts in the throttle or gives a count back. */
export interface CoreApp extends CoreParts {
  readonly attempts: sinon.SinonSpy<Parameters<AuthnThrottle['attempt']>>;
  readonly succeeds: sinon.SinonSpy<Parameters<AuthnThrottle['succeed']>>;
}

/** Starts the services of the harness; the stubs and the containers of a case go after it. */
export function useCoreApp(): (opts?: CoreOptions, config?: ConfigOverrides) => Promise<CoreApp> {
  afterEach(async () => {
    sinon.restore();
    await disposeTestApps();
  });

  return async (opts, config) => {
    const parts = await buildCore(config, opts);
    return { ...parts, attempts: sinon.spy(parts.throttle, 'attempt'), succeeds: sinon.spy(parts.throttle, 'succeed') };
  };
}

/** A strategy for bearer credentials, per request and without throttle keys unless `opts` says otherwise. */
export const strategy = (name: string, opts: { kinds?: string[]; interactive?: boolean; keys?: (c: Credentials, x: AuthnContext) => ThrottleKey[]; verify: (c: Credentials) => StrategyOutcome | Promise<StrategyOutcome> }): FakeStrategy =>
  new FakeStrategy({ kinds: ['bearer'], interactive: false, keys: () => [], ...opts, name });

/** Lists the strategies in `authn.strategies` under their names, in this order. */
export const listed = (...strategies: readonly FakeStrategy[]): StrategySpec[] => strategies.map((instance) => ({ name: instance.name, service: `Svc_${instance.name.replace(/\W/g, '_')}`, instance, listed: true }));

export const ctx = (over: Partial<AuthnContext> = {}): AuthnContext => ({ now: new Date(), ip: IP_A, purpose: 'login', ...over });
export const bearer = (token: string): Credentials => ({ kind: 'bearer', token });
export const tokenOf = (c: Credentials): string => (c as { token?: string }).token ?? '';

export const seed = (p: CoreParts, u: KitUser = ALICE, status?: Partial<Omit<IdentityStatus, 'exists'>>): Promise<IdentityRef> => fakeSeedPort(p.identities, p.passwords).user({ login: u.login, email: u.login, password: u.password, status });

export const login = (p: CoreParts, over?: Partial<AuthnContext>): Promise<AuthenticationResult> => p.service.authenticate(pw(ALICE.login, ALICE.password), ctx(over));

export function success(r: AuthenticationResult): Success {
  assert.strictEqual(r.status, 'success', JSON.stringify(r));
  return r;
}

export function failure(r: AuthenticationResult, reason: string): Failure {
  assert.strictEqual(r.status, 'failure', JSON.stringify(r));
  assert.strictEqual(r.reason, reason, JSON.stringify(r));
  return r;
}

/** The pending session of a login that needs a second step. */
export function pendingOf(r: AuthenticationResult): SessionHandle {
  assert.strictEqual(r.status, 'mfa_required', JSON.stringify(r));
  return r.pending;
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
  return { a, pending: pendingOf(await login(p)) };
}

export const failuresOf = (p: CoreParts, type: AuthnEvent['type']): AuthnEvent[] => p.events.ofType(type).filter((e) => e.outcome === 'failure');
export const reasonsOf = (p: CoreParts, type: AuthnEvent['type']): (string | undefined)[] => failuresOf(p, type).map((e) => e.reason);

/** The keys of each counted or given back call, as `kind=value`; of one flow, or of all. */
export const callKeys = (calls: CoreApp['attempts'] | CoreApp['succeeds'], flow?: ThrottleFlow): string[][] => calls.args.filter((args) => flow === undefined || args[1] === flow).map(([keys]) => keys.map((k) => `${k.kind}=${k.value}`));

/** The keys of the `mfa` and `reauth` flows. */
export const identityKeys = (id: IdentityRef, ip: string | null = IP_A): string[] => [`account=${id.id}`, `account-ip=${id.id}|${ip ?? ''}`, ...(ip ? [`ip=${ip}`] : [])];

/** How many credentials the strategies verified. */
export const verifyCalls = (p: CoreParts): number => p.strategies.reduce((n, s) => n + (s.instance instanceof FakeStrategy ? s.instance.verifyCalls.length : 0), 0);
