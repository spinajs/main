import assert from 'node:assert/strict';
import type { AuthenticationResult, IdentityRef, SessionHandle, TokenCreateOptions, TokenCreateResult } from '@spinajs/authn/contracts';
import type { ConfigOverrides } from '../harness/config.js';
import type { HttpRequest, ProbeBody } from '../harness/http.js';
import type { CookieJar } from '../helpers/cookies.js';
import { ALICE, auth, expectMfaRequired, expectSuccess, probe, pw, routes, seedUser, send } from './steps.js';
import type { KitUser } from './steps.js';
import type { CaseKit, HarnessWith } from './types.js';

export const SECOND = 1000;
export const MINUTE = 60 * SECOND;
export const DAY = 86_400 * SECOND;

export const FRESH_AUTH_300 = { authn: { freshAuth: { maxAgeSeconds: 300 } } } satisfies ConfigOverrides;

/** One free login attempt per account, then one second of waiting. */
export const LOGIN_ACCOUNT_1S = { authn: { throttle: { login: { account: { free: 1, baseDelayMs: 1000, maxDelayMs: 1000 } } } } } satisfies ConfigOverrides;

export const after = (k: CaseKit, ms: number): Date => new Date(k.clock.now().getTime() + ms);

export const is2xx = (status: number): boolean => status >= 200 && status < 300;

/** The session of a result that must be a success with one. */
export function sessionOf(res: AuthenticationResult): SessionHandle {
  expectSuccess(res);
  assert.ok(res.session, 'the login issues a session');
  return res.session;
}

/** Seeds the user and logs it in with its password: an active session. */
export async function activeLogin(h: HarnessWith<'service' | 'seed'>, k: CaseKit, u: KitUser = ALICE) {
  const a = await seedUser(h, u);
  const r = await auth(h, k, pw(u.login, u.password));
  expectSuccess(r);
  return { a, r, session: sessionOf(r) };
}

/** ALICE enrolled and logged in with the password: a pending session. */
export async function pendingLogin(h: HarnessWith<'service' | 'seed' | 'mfa'>, k: CaseKit) {
  const a = await seedUser(h, ALICE);
  await h.mfa.enrol(a);
  const r = await auth(h, k, pw(ALICE.login, ALICE.password));
  expectMfaRequired(r);
  return { a, r };
}

/** Logs a seeded user in over HTTP; the jar then holds the returned session cookie. */
export async function httpLogin(h: HarnessWith<'http' | 'http.routes.login'>, jar: CookieJar, u: KitUser = ALICE): Promise<string> {
  const res = await send(h, routes(h).login(u.login, u.password), jar);
  assert.strictEqual(res.status, 200, `the login answered ${res.status}`);
  return jar.get(h.http.sessionCookie) ?? assert.fail('the login sets the session cookie');
}

export async function probePrincipal(h: HarnessWith<'http'>, jar?: CookieJar, headers?: HttpRequest['headers']): Promise<ProbeBody['principal']> {
  const res = await send(h, { ...probe(h, 'GET'), ...(headers ? { headers } : {}) }, jar);
  return (res.body as ProbeBody).principal;
}

/** A valid personal token of `owner`, one day ahead. */
export async function mintPat(h: HarnessWith<'tokens'>, k: CaseKit, owner: IdentityRef, over: Partial<Extract<TokenCreateOptions, { kind: 'pat' | 'service' }>> = {}): Promise<Extract<TokenCreateResult, { ok: true }>> {
  const t = await h.tokens.create(owner, { name: 'kit', kind: 'pat', expiresAt: after(k, DAY), ...over }, k.ctx());
  assert.ok(t.ok, `the token is minted: ${JSON.stringify(t)}`);
  return t;
}
