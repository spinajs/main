import 'mocha';
import { expect } from 'chai';
import { BotCheckMiddleware, CONTROLLED_DESCRIPTOR_SYMBOL, HTTP_CONFIGURATION_SCHEMA, RateLimitMiddleware, resolveRouteMiddlewares } from '@spinajs/http';
import type { IController, IControllerDescriptor, IMiddlewareContext, IRateLimitOptions, IRoute, RouteMiddleware } from '@spinajs/http';
import { AUTHN_CONFIGURATION_SCHEMA } from '@spinajs/authn/schemas';
import { AUTHN_SESSION_CONFIGURATION_SCHEMA } from '@spinajs/authn-session';
import type { IContainer } from '@spinajs/di';
import { configurationViolations, createTestApp, disposeTestApps } from '@spinajs/testing';

import { AUTHN_FAILURE_BODY, AUTHN_HTTP_CONFIGURATION_SCHEMA, AUTHN_HTTP_RATE_LIMITS, AUTHN_HTTP_SESSION_RATE_LIMITS, pendingSessionKey, pendingSessionKeyOf } from '../../src/index.js';
import { AuthnIpThrottleMiddleware } from '../../src/middleware/ip-throttle.js';
import { AuthnActiveRoleController } from '../../src/v3/controllers/AuthnActiveRoleController.js';
import { AuthnCodeLoginController } from '../../src/v3/controllers/AuthnCodeLoginController.js';
import { AuthnCredentialAdminController } from '../../src/v3/controllers/AuthnCredentialAdminController.js';
import { AuthnImpersonationController } from '../../src/v3/controllers/AuthnImpersonationController.js';
import { AuthnJwksController } from '../../src/v3/controllers/AuthnJwksController.js';
import { AuthnKeysController } from '../../src/v3/controllers/AuthnKeysController.js';
import { AuthnLoginController } from '../../src/v3/controllers/AuthnLoginController.js';
import { AuthnMfaController } from '../../src/v3/controllers/AuthnMfaController.js';
import { AuthnMfaEnrolmentController } from '../../src/v3/controllers/AuthnMfaEnrolmentController.js';
import { AuthnPasskeyController } from '../../src/v3/controllers/AuthnPasskeyController.js';
import { AuthnPasswordController } from '../../src/v3/controllers/AuthnPasswordController.js';
import { AuthnReauthController } from '../../src/v3/controllers/AuthnReauthController.js';
import { AuthnRegistrationController } from '../../src/v3/controllers/AuthnRegistrationController.js';
import { AuthnSessionsController } from '../../src/v3/controllers/AuthnSessionsController.js';
import { AuthnTokenRevocationController } from '../../src/v3/controllers/AuthnTokenRevocationController.js';
import { AuthnTokensController } from '../../src/v3/controllers/AuthnTokensController.js';
import { AuthnVerificationController } from '../../src/v3/controllers/AuthnVerificationController.js';

type Ctor = abstract new (...args: never[]) => object;
type Name = keyof typeof AUTHN_HTTP_RATE_LIMITS | keyof typeof AUTHN_HTTP_SESSION_RATE_LIMITS;

interface Answer {
  readonly status: number;
  readonly body: unknown;
  readonly retryAfter: boolean;
}

const FAILURE: Answer = { status: 401, body: AUTHN_FAILURE_BODY, retryAfter: true };
/** A throttled password says nothing of the throttle. */
const PASSWORD: Answer = { ...FAILURE, retryAfter: false };
const CHALLENGE_SENT: Answer = { status: 202, body: { Ok: true }, retryAfter: false };
const throttled = (what = 'requests'): Answer => ({ status: 429, body: { error: 'throttled', message: `too many ${what}, try again later` }, retryAfter: true });

const IP = 'address';
/** Counts a pending session on a key of its own. */
const PENDING = 'pending session, else address';
const PRINCIPAL = 'principal';
const PENDING_OR_PRINCIPAL = 'pending session, else principal';
type Counted = typeof IP | typeof PENDING | typeof PRINCIPAL | typeof PENDING_OR_PRINCIPAL;

/** Controller, handler, `authn.http.rateLimit.<name>`, requests per seconds, what is counted, the throttled answer. */
const LIMITED: [Ctor, string, Name, string, Counted, Answer][] = [
  [AuthnLoginController, 'login', 'login', '30/60', IP, FAILURE],
  [AuthnCodeLoginController, 'login', 'codeLogin', '30/60', IP, FAILURE],
  [AuthnKeysController, 'login', 'keysLogin', '30/60', IP, FAILURE],
  [AuthnPasskeyController, 'login', 'passkeysLogin', '30/60', IP, FAILURE],
  [AuthnKeysController, 'challenge', 'keysChallenge', '30/60', IP, throttled('key challenges')],
  [AuthnPasskeyController, 'challenge', 'passkeysChallenge', '30/60', PENDING, throttled('passkey challenges')],
  [AuthnCodeLoginController, 'request', 'codeRequest', '10/600', IP, throttled('code requests')],
  [AuthnPasswordController, 'requestReset', 'passwordResetRequest', '10/600', IP, throttled('reset requests')],
  [AuthnPasswordController, 'reset', 'passwordReset', '10/600', IP, FAILURE],
  [AuthnVerificationController, 'verify', 'verify', '20/600', IP, throttled('verification attempts')],
  [AuthnRegistrationController, 'register', 'register', '10/3600', IP, throttled('registrations')],

  [AuthnMfaController, 'verify', 'mfaVerify', '10/300', PENDING, FAILURE],
  [AuthnMfaController, 'recovery', 'mfaVerify', '10/300', PENDING, FAILURE],
  [AuthnMfaController, 'challenge', 'mfaChallenge', '5/600', PENDING_OR_PRINCIPAL, CHALLENGE_SENT],
  [AuthnMfaController, 'stepUp', 'mfaStepUp', '10/300', PRINCIPAL, FAILURE],
  [AuthnReauthController, 'reauth', 'reauth', '10/300', PRINCIPAL, PASSWORD],
  [AuthnActiveRoleController, 'switch', 'activeRole', '20/60', PRINCIPAL, throttled()],
  [AuthnImpersonationController, 'start', 'impersonate', '10/600', PRINCIPAL, throttled()],
  [AuthnPasswordController, 'change', 'passwordChange', '10/600', PRINCIPAL, PASSWORD],
  [AuthnVerificationController, 'request', 'verifyRequest', '5/3600', PRINCIPAL, throttled('verification requests')],
  [AuthnTokensController, 'create', 'tokens', '20/600', PRINCIPAL, throttled()],
  [AuthnTokensController, 'rotate', 'tokens', '20/600', PRINCIPAL, throttled()],
  [AuthnKeysController, 'register', 'keys', '20/600', PRINCIPAL, throttled()],
  [AuthnPasskeyController, 'options', 'passkeys', '20/600', PRINCIPAL, throttled()],
  [AuthnPasskeyController, 'register', 'passkeys', '20/600', PRINCIPAL, throttled()],
  [AuthnMfaEnrolmentController, 'begin', 'mfaEnrolment', '10/600', PENDING_OR_PRINCIPAL, throttled()],
  [AuthnMfaEnrolmentController, 'confirm', 'mfaEnrolment', '10/600', PENDING_OR_PRINCIPAL, throttled()],
  [AuthnMfaEnrolmentController, 'disable', 'mfaEnrolment', '10/600', PRINCIPAL, throttled()],
  [AuthnMfaEnrolmentController, 'recoveryCodes', 'mfaEnrolment', '10/600', PRINCIPAL, throttled()],
  [AuthnCredentialAdminController, 'passwordReset', 'adminPasswordReset', '30/600', PRINCIPAL, throttled()],
  [AuthnCredentialAdminController, 'mfaReset', 'adminCredentials', '60/600', PRINCIPAL, throttled()],
  [AuthnCredentialAdminController, 'sessions', 'adminCredentials', '60/600', PRINCIPAL, throttled()],
  [AuthnCredentialAdminController, 'tokens', 'adminCredentials', '60/600', PRINCIPAL, throttled()],
];

/** Cheap reads and changes of the caller's own data, and a revocation that has only its IP throttle. */
const UNLIMITED: [Ctor, string[]][] = [
  [AuthnLoginController, ['logout', 'whoami']],
  [AuthnPasswordController, ['policy']],
  [AuthnJwksController, ['jwks']],
  [AuthnTokenRevocationController, ['revoke']],
  [AuthnActiveRoleController, ['state']],
  [AuthnImpersonationController, ['state', 'stop']],
  [AuthnTokensController, ['list', 'revoke', 'update']],
  [AuthnKeysController, ['list', 'revoke']],
  [AuthnPasskeyController, ['list', 'remove']],
  [AuthnMfaEnrolmentController, ['status']],
  [AuthnSessionsController, ['list', 'revoke', 'revokeOthers']],
];

const SCHEMAS = [AUTHN_CONFIGURATION_SCHEMA, AUTHN_HTTP_CONFIGURATION_SCHEMA, AUTHN_SESSION_CONFIGURATION_SCHEMA, HTTP_CONFIGURATION_SCHEMA];
const NAMES = [...Object.keys(AUTHN_HTTP_RATE_LIMITS), ...Object.keys(AUTHN_HTTP_SESSION_RATE_LIMITS)];
const CONTROLLER = {} as IController;

const descriptorOf = (controller: Ctor) => Reflect.getMetadata(CONTROLLED_DESCRIPTOR_SYMBOL, controller.prototype) as IControllerDescriptor;
const routeOf = (controller: Ctor, method: string): IRoute => descriptorOf(controller).Routes.get(method)!;
const optionsOf = (controller: Ctor, method: string) => routeOf(controller, method).Middlewares.find((m) => m.Type === RateLimitMiddleware)!.Options[0] as IRateLimitOptions;
const appWith = async (rateLimit: Record<string, unknown>) => (await createTestApp({ scope: 'child', bootstrap: false, schemas: SCHEMAS, config: { authn: { http: { rateLimit } } } })).container;

/** The middlewares of a route that are on, as the server mounts them. */
async function mountedOn(controller: Ctor, method: string, container: IContainer): Promise<RouteMiddleware[]> {
  const route = routeOf(controller, method);
  const mounted = (await resolveRouteMiddlewares(descriptorOf(controller), route, container)).filter((m) => m.isEnabled(route, CONTROLLER));
  for (const m of mounted) await m.onRegister?.(route, `/${controller.name}/${method}`, CONTROLLER);
  return mounted;
}

async function limitOf(controller: Ctor, method: string, container: IContainer): Promise<RateLimitMiddleware> {
  const limits = (await mountedOn(controller, method, container)).filter((m) => m instanceof RateLimitMiddleware);
  expect(limits).to.have.length(1);
  return limits[0];
}

function countedOf(controller: Ctor, method: string, by: string): Counted {
  const pending = optionsOf(controller, method).key === pendingSessionKey;
  if (by === 'ip') return pending ? PENDING : IP;
  return pending ? PENDING_OR_PRINCIPAL : PRINCIPAL;
}

describe('the shipped rate limits of the authn routes', function () {
  this.timeout(20000);
  afterEach(disposeTestApps);

  for (const [controller, method, name, numbers, counted, answer] of LIMITED) {
    it(`${controller.name}.${method}: ${numbers} per ${counted} from authn.http.rateLimit.${name}, answered ${answer.status}`, async () => {
      const shipped = await limitOf(controller, method, await appWith({}));
      expect(`${shipped.limit}/${shipped.windowSeconds}`).to.eq(numbers);
      expect(countedOf(controller, method, shipped.by)).to.eq(counted);

      // A window per name tells which key the route reads; limit 0 refuses the first request.
      const closed = await limitOf(controller, method, await appWith(Object.fromEntries(NAMES.map((n, i) => [n, { limit: 0, windowSeconds: 1000 + i }]))));
      const window = 1000 + NAMES.indexOf(name);
      expect(closed.windowSeconds).to.eq(window);

      const set: string[] = [];
      const refused = (await closed.onBefore({ req: { socket: {} }, res: { set: (header: string) => set.push(header) }, storage: {} } as unknown as IMiddlewareContext))!;
      expect([refused.statusCode, refused.data]).to.deep.eq([answer.status, answer.body]);
      const headers = Object.fromEntries(refused.headers.map((h) => [h.Name, h.Value]));
      expect(headers['Cache-Control']).to.eq('no-store');
      expect(headers['Retry-After']).to.eq(answer.retryAfter ? String(window) : undefined);
      expect([...set, ...Object.keys(headers)].filter((h) => h.startsWith('X-RateLimit'))).to.deep.eq([]);
    });
  }

  it('the limit and the IP throttle of one route give the same answer', () => {
    const throttled = LIMITED.map(([controller, method]) => ({ route: `${controller.name}.${method}`, limit: optionsOf(controller, method), gate: routeOf(controller, method).Middlewares.find((m) => m.Type === AuthnIpThrottleMiddleware) })).filter((r) => r.gate);
    expect(throttled).to.have.length(10);
    for (const { route, limit, gate } of throttled) expect(gate!.Options[1], route).to.eq(limit.answer);
  });

  it('no other route has a limit', () => {
    const controllers = new Set([...LIMITED, ...UNLIMITED].map(([c]) => c));
    const without = [...controllers].flatMap((c) => [...descriptorOf(c).Routes].filter(([, route]) => !route.Middlewares.some((m) => m.Type === RateLimitMiddleware)).map(([method]) => `${c.name}.${String(method)}`));
    expect(without).to.have.members(UNLIMITED.flatMap(([c, methods]) => methods.map((method) => `${c.name}.${method}`)));
  });

  it("runs in the 'outer' stage, so it refuses before the bot check and the IP throttle spend anything", async () => {
    const container = await appWith({});
    const stages = { limit: new Set<unknown>(), gates: new Set<unknown>() };
    for (const [controller, method] of LIMITED) {
      for (const m of await mountedOn(controller, method, container)) {
        if (m instanceof RateLimitMiddleware) stages.limit.add(m.Stage);
        if (m instanceof BotCheckMiddleware || m instanceof AuthnIpThrottleMiddleware) stages.gates.add(m.Stage);
      }
    }
    expect([...stages.limit]).to.deep.eq(['outer']);
    expect([...stages.gates]).to.not.include('outer').and.to.not.be.empty;
  });

  it('a session that is not pending, and no cookie secret, give no pending-session key', () => {
    const ctx = (state: string) => ({ storage: { AuthnSession: { handle: { id: 'raw-session-a', state } } } }) as unknown as IMiddlewareContext;
    expect(pendingSessionKeyOf(ctx('pending'), 'secret')).to.match(/^pending:[0-9a-f]{64}$/);
    expect(pendingSessionKeyOf(ctx('active'), 'secret')).to.eq(undefined);
    for (const secret of [undefined, '']) expect(pendingSessionKeyOf(ctx('pending'), secret)).to.eq(undefined);
  });

  describe('schema', () => {
    const bad = (rateLimit: unknown) => configurationViolations({ schemas: SCHEMAS, config: { authn: { http: { rateLimit } } } });

    it('takes false, a partial override and a full one', async () => {
      expect(await bad({ login: false, register: { limit: 50 }, activeRole: { limit: 5, windowSeconds: 30, by: 'ip' } })).to.deep.eq([]);
    });

    for (const [label, value] of [
      ['an unknown route name', { logn: false }],
      ['an unknown setting', { login: { limt: 5 } }],
      ['a negative limit', { login: { limit: -1 } }],
      ['a zero window', { login: { windowSeconds: 0 } }],
      ['an unknown key kind', { activeRole: { by: 'session' } }],
      ['true', { login: true }],
      ['headers, locked off by the route', { activeRole: { headers: true } }],
    ] as const) {
      it(`refuses ${label}`, async () => {
        expect(await bad(value)).to.not.deep.eq([]);
      });
    }
  });
});
