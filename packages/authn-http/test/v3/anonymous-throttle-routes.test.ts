import 'mocha';
import { expect } from 'chai';
import { DI } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { HTTP_ERROR_MAP } from '@spinajs/http';
import type { Request } from '@spinajs/http';
import { AuthnThrottle, PasskeyChallengesFull, PasskeyService } from '@spinajs/authn/contracts';
import type { AuthnContext, PasskeyCeremony, ThrottleFlow, ThrottleKey } from '@spinajs/authn/contracts';

import { AuthnPasskeyController, PasskeyChallengesFullAnswer } from '../../src/v3/controllers/AuthnPasskeyController.js';
import { AuthnVerificationController } from '../../src/v3/controllers/AuthnVerificationController.js';
import { callRoute } from '../support/route-call.js';
import { fakeContainer } from '@spinajs/testing';
import { bindConfigurationContainer } from '@spinajs/configuration';

const IP = '192.0.2.7';
const RETRY_AFTER = 29;

class RefusingThrottle extends AuthnThrottle {
  public readonly attempts: { keys: readonly ThrottleKey[]; flow: ThrottleFlow }[] = [];
  public refuse = false;

  public async attempt(keys: readonly ThrottleKey[], flow: ThrottleFlow): Promise<{ allowed: true } | { allowed: false; retryAfterSeconds: number }> {
    this.attempts.push({ keys, flow });
    return this.refuse ? { allowed: false, retryAfterSeconds: RETRY_AFTER } : { allowed: true };
  }

  public async succeed(): Promise<void> {
    throw new Error('nothing to clear');
  }
}

class StubPasskeys extends PasskeyService {
  public readonly calls: { ctx: AuthnContext; identity?: unknown }[] = [];
  public full = false;

  public async challenge(ctx: AuthnContext, identity?: unknown): Promise<PasskeyCeremony> {
    this.calls.push({ ctx, identity });
    if (this.full) throw new PasskeyChallengesFull();
    return { challengeId: 'cid', options: { challenge: 'abc' } };
  }

  public async registrationOptions(): Promise<never> {
    throw new Error('not used');
  }

  public async register(): Promise<never> {
    throw new Error('not used');
  }

  public async list(): Promise<never> {
    throw new Error('not used');
  }

  public async remove(): Promise<never> {
    throw new Error('not used');
  }
}

class StubPasswords {
  public result: unknown = { status: 'invalid' };
  public readonly secrets: string[] = [];

  public async redeemVerification(secret: string): Promise<never> {
    this.secrets.push(secret);
    return this.result as never;
  }
}

interface Answer {
  readonly status: number;
  readonly body: unknown;
  readonly noStore: boolean;
  readonly retryAfter: string | undefined;
}

function answerOf(res: unknown): Answer {
  const r = res as { _errorCode: number; responseData: unknown; options?: { Headers?: { Name: string; Value: string }[] } };
  const headers = r.options?.Headers ?? [];
  return { status: r._errorCode, body: r.responseData, noStore: headers.some((h) => h.Name === 'Cache-Control' && h.Value === 'no-store'), retryAfter: headers.find((h) => h.Name === 'Retry-After')?.Value };
}

const request = (body: unknown, extra: object = {}, ip: string = IP): Request => ({ body, headers: { 'user-agent': 'mocha' }, storage: { ClientIp: ip, ...extra } }) as unknown as Request;

function wire<T extends object>(controller: T, services: Map<unknown, unknown>): T {
  const container = { resolve: async (type: unknown) => services.get(type) } as unknown as IContainer;
  Object.assign(controller, { Container: container });
  return bindConfigurationContainer(controller, fakeContainer({}));
}

const refusalOf = (answer: Promise<unknown>): Promise<unknown> => answer.then(() => expect.fail('the route answered'), (error: unknown) => error);

describe('anonymous routes with an ip throttle', () => {
  describe('POST /auth/verify', () => {
    function world() {
      const passwords = new StubPasswords();
      const controller = wire(new AuthnVerificationController(), new Map<unknown, unknown>([[AuthnThrottle, new RefusingThrottle()]]));
      Object.assign(controller, { Passwords: passwords });
      return { controller, passwords };
    }

    it('answers 429 with Retry-After when the service reports a throttled ip, and not invalid_secret', async () => {
      const w = world();
      w.passwords.result = { status: 'throttled', retryAfterSeconds: RETRY_AFTER };
      const res = answerOf(await callRoute(w.controller, 'verify', request({ secret: 'some.secret' })));
      expect(res.status).to.eq(429);
      expect(res.retryAfter).to.eq(String(RETRY_AFTER));
      expect(res.noStore).to.eq(true);
      expect(res.body).to.deep.include({ error: 'throttled' });
    });

    it('keeps the one invalid_secret answer for a refused secret', async () => {
      const w = world();
      const res = answerOf(await callRoute(w.controller, 'verify', request({ secret: 'wrong' })));
      expect(res.status).to.eq(400);
      expect(res.body).to.deep.include({ error: 'invalid_secret' });
    });
  });

  describe('POST /auth/passkeys/challenge', () => {
    function world() {
      const throttle = new RefusingThrottle();
      const passkeys = new StubPasskeys();
      const controller = wire(
        new AuthnPasskeyController(),
        new Map<unknown, unknown>([
          [AuthnThrottle, throttle],
          [PasskeyService, passkeys],
        ]),
      );
      return { controller, throttle, passkeys };
    }

    it('counts an anonymous caller in the login flow on its ip, IPv6 on the /64', async () => {
      const w = world();
      await callRoute(w.controller, 'challenge', request({}));
      await callRoute(w.controller, 'challenge', request({}, {}, '2001:db8::1'));
      await callRoute(w.controller, 'challenge', request({}, {}, '2001:db8::ffff'));
      expect(w.throttle.attempts).to.deep.eq([
        { keys: [{ kind: 'ip', value: IP }], flow: 'login' },
        { keys: [{ kind: 'ip', value: '2001:db8::/64' }], flow: 'login' },
        { keys: [{ kind: 'ip', value: '2001:db8::/64' }], flow: 'login' },
      ]);
    });

    it('answers 429 with Retry-After to a throttled ip and issues no challenge', async () => {
      const w = world();
      w.throttle.refuse = true;
      const res = answerOf(await callRoute(w.controller, 'challenge', request({})));
      expect(res.status).to.eq(429);
      expect(res.retryAfter).to.eq(String(RETRY_AFTER));
      expect(w.passkeys.calls).to.have.length(0);
    });

    const USER = { type: 'user', id: 'u1' };
    const SESSIONS: Record<string, object | undefined> = {
      'no session': undefined,
      'a pending session': { handle: { state: 'pending' }, identity: USER, facts: { method: 'password' } },
      'an active session': { handle: { state: 'active' }, identity: USER, facts: { method: 'password' } },
      'an impersonation': { handle: { state: 'active' }, identity: USER, impersonator: { type: 'user', id: 'admin' } },
    };
    const challengeOf = (w: ReturnType<typeof world>, session: string, body: object) => callRoute(w.controller, 'challenge', request(body, SESSIONS[session] ? { AuthnSession: SESSIONS[session] } : {}));

    for (const [session, body, bound] of [
      ['no session', {}, false],
      ['a pending session', {}, true],
      ['a pending session', { purpose: 'mfa' }, true],
      ['an active session', {}, false],
      ['an active session', { purpose: 'mfa' }, true],
      ['an active session', { purpose: 'mfa', identity: { type: 'user', id: 'u2' }, username: 'bob' }, true],
      ['an impersonation', {}, false],
    ] as [string, object, boolean][]) {
      it(`${session} with ${JSON.stringify(body)} gets ${bound ? 'an unthrottled challenge bound to its own identity' : 'the login challenge'}`, async () => {
        const w = world();
        expect(answerOf(await challengeOf(w, session, body)).status).to.eq(200);
        expect(w.throttle.attempts).to.have.length(bound ? 0 : 1);
        expect(w.passkeys.calls[0].identity).to.deep.eq(bound ? USER : undefined);
      });
    }

    for (const [session, code] of [
      ['no session', 'unauthenticated'],
      ['an impersonation', 'impersonating'],
    ]) {
      it(`${session} with purpose mfa is refused: ${code}`, async () => {
        const w = world();
        const err = await challengeOf(w, session, { purpose: 'mfa' }).then(
          () => null,
          (e: { error?: string }) => e,
        );
        expect(err?.error).to.eq(code);
        expect(w.passkeys.calls).to.have.length(0);
      });
    }

    it('another purpose answers 400 invalid_purpose', async () => {
      const w = world();
      const res = answerOf(await challengeOf(w, 'an active session', { purpose: 'login' }));
      expect(res.status).to.eq(400);
      expect(res.body).to.deep.include({ error: 'invalid_purpose' });
      expect(w.passkeys.calls).to.have.length(0);
    });

    for (const session of ['a pending session', 'an active session']) {
      it(`refuses the step challenge of ${session} while the challenge store is full`, async () => {
        const w = world();
        w.passkeys.full = true;
        expect(await refusalOf(challengeOf(w, session, { purpose: 'mfa' }))).to.be.instanceOf(PasskeyChallengesFull);
      });
    }

    it('answers 503 with Retry-After and the code while the challenge store is full', async () => {
      const w = world();
      w.passkeys.full = true;
      const error = await refusalOf(callRoute(w.controller, 'challenge', request({})));
      expect(error).to.deep.include({ status: 503, code: 'challenge_store_full' });

      expect(DI.get(HTTP_ERROR_MAP)?.get(PasskeyChallengesFull.name)).to.eq(PasskeyChallengesFullAnswer);
      const res = new PasskeyChallengesFullAnswer(error as PasskeyChallengesFull);
      expect(res.statusCode).to.eq(503);
      expect(answerOf(res)).to.include({ noStore: true, retryAfter: '30' });
    });
  });
});
