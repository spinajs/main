import 'mocha';
import { expect } from 'chai';
import { Configuration, bindConfigurationContainer } from '@spinajs/configuration';
import { CONTROLLED_DESCRIPTOR_SYMBOL, HTTP_CONFIGURATION_SCHEMA, MemoryThrottleStore, RateLimitMiddleware } from '@spinajs/http';
import type { IController, IControllerDescriptor, IRateLimitOptions, IRoute, Response } from '@spinajs/http';
import { createTestApp, disposeTestApps } from '@spinajs/testing';
import { DataValidator } from '@spinajs/validation';

import { AUTHZ_HTTP_CONFIGURATION_SCHEMA, AUTHZ_HTTP_RATE_LIMITS, AccessController, DecisionsController, ExplainController } from '../src/index.js';

const SCHEMAS = [AUTHZ_HTTP_CONFIGURATION_SCHEMA, HTTP_CONFIGURATION_SCHEMA];
const DEFAULTS = AUTHZ_HTTP_RATE_LIMITS;
type Name = keyof typeof DEFAULTS;

type Ctor = abstract new (...args: never[]) => unknown;

const CONTROLLER = {} as IController;
const ALICE = { type: 'user', id: 'alice', authenticated: true, source: 'session', attributes: {} };
const BOB = { type: 'user', id: 'bob', authenticated: true, source: 'session', attributes: {} };
const signedIn = (principal: object) => ({ realIp: '192.0.2.10', Principal: principal });
const TOO_MANY = { error: { code: 'E_TOO_MANY_REQUESTS', message: 'Too many requests, try again later' } };

const nest = (path: string, value: unknown): Record<string, unknown> => path.split('.').reduceRight<unknown>((inner, key) => ({ [key]: inner }), value) as Record<string, unknown>;

function routeOf(controller: Ctor, method: string): IRoute {
  const descriptor = Reflect.getMetadata(CONTROLLED_DESCRIPTOR_SYMBOL, controller.prototype) as IControllerDescriptor;
  const route = descriptor.Routes.get(method);
  if (!route) throw new Error(`${controller.name}.${method} is not a route`);
  return route;
}

function limitsOf(controller: Ctor, method: string): IRateLimitOptions[] {
  return routeOf(controller, method)
    .Middlewares.filter((m) => m.Type === RateLimitMiddleware)
    .map((m) => m.Options[0] as IRateLimitOptions);
}

interface Hit {
  readonly passed: boolean;
  readonly status?: number;
  readonly body?: unknown;
  readonly set: Record<string, string>;
  /** Headers the answer carries itself, apart from those set on `res`. */
  readonly answerHeaders?: Record<string, string>;
}

/** The route's RateLimitMiddleware as the server mounts it, against `config` checked by the shipped schema. */
async function mounted(controller: Ctor, method: string, config: Record<string, unknown> = {}) {
  const [options] = limitsOf(controller, method);
  const { container } = await createTestApp({ scope: 'child', bootstrap: false, schemas: SCHEMAS, config });
  const mw = bindConfigurationContainer(new RateLimitMiddleware(options), container);
  Object.defineProperty(mw, 'Store', { value: new MemoryThrottleStore() });
  Object.defineProperty(mw, 'Configuration', { value: await container.resolve(Configuration) });
  Object.defineProperty(mw, 'Validator', { value: await container.resolve(DataValidator) });
  const route = routeOf(controller, method);
  if (mw.isEnabled(route, CONTROLLER)) await mw.onRegister(route, `/${method}`);

  const hit = async (storage: Record<string, unknown>): Promise<Hit> => {
    const set: Record<string, string> = {};
    const res = {
      set(name: string, value: string) {
        set[name] = value;
        return this;
      },
    };
    const answer = (await mw.onBefore({ req: { socket: {}, params: {} } as never, res: res as never, storage: storage as never })) as Response | undefined;
    return answer
      ? { passed: false, status: answer.statusCode, body: answer.data, set, answerHeaders: Object.fromEntries(answer.headers.map((h) => [h.Name, String(h.Value)])) }
      : { passed: true, set };
  };
  return { mw, hit };
}

async function exhaust(m: Awaited<ReturnType<typeof mounted>>, limit: number, storage: Record<string, unknown>): Promise<Hit> {
  for (let i = 0; i < limit; i++) expect((await m.hit(storage)).passed, `request ${i + 1}`).to.eq(true);
  return m.hit(storage);
}

const ROUTES: [Ctor, string, Name][] = [
  [AccessController, 'checks', 'checks'],
  [AccessController, 'events', 'events'],
  [ExplainController, 'explain', 'explain'],
  [DecisionsController, 'explain', 'decisions'],
];

const UNLIMITED: [Ctor, string][] = [
  [AccessController, 'summary'],
];

// One route of each group.
const GROUPS: [Ctor, string, Name][] = [
  [AccessController, 'checks', 'checks'],
  [AccessController, 'events', 'events'],
  [ExplainController, 'explain', 'explain'],
  [DecisionsController, 'explain', 'decisions'],
];

describe('authz-http: the limits of checks, events, explain and decisions', function () {
  this.timeout(20000);
  afterEach(disposeTestApps);

  it('each limited route carries one @RateLimit on authz.http.rateLimit.<name> with the shipped default', () => {
    for (const [controller, method, name] of ROUTES) {
      const limits = limitsOf(controller, method);
      expect(limits, `${controller.name}.${method}`).to.have.length(1);
      expect(limits[0].config, `${controller.name}.${method}`).to.eq(`authz.http.rateLimit.${name}`);
      expect(limits[0].default, `${controller.name}.${method}`).to.deep.eq(DEFAULTS[name]);
    }
  });

  it('the shipped defaults', () => {
    expect(DEFAULTS).to.deep.eq({ checks: { limit: 120, windowSeconds: 60, by: 'principal' }, events: { limit: 10, windowSeconds: 60, by: 'principal' }, explain: { limit: 30, windowSeconds: 60, by: 'principal' }, decisions: { limit: 30, windowSeconds: 60, by: 'principal' } });
  });

  it('routes the adoption report leaves unlimited carry no @RateLimit', () => {
    for (const [controller, method] of UNLIMITED) expect(limitsOf(controller, method), `${controller.name}.${method}`).to.deep.eq([]);
  });

  it('the schema fills authz.http.rateLimit with the shipped defaults', async () => {
    const { container } = await createTestApp({ scope: 'child', bootstrap: false, schemas: SCHEMAS, config: {} });
    expect((await container.resolve(Configuration)).get('authz.http.rateLimit')).to.deep.eq(DEFAULTS);
  });

  it('the schema refuses a value it cannot enforce and a name it does not know', async () => {
    for (const value of [{ checks: { limit: -1 } }, { checks: { by: 'session' } }, { checks: true }, { nope: { limit: 1 } }]) {
      let error: unknown;
      try {
        await createTestApp({ scope: 'child', bootstrap: false, schemas: SCHEMAS, config: nest('authz.http.rateLimit', value) });
      } catch (e) {
        error = e;
      }
      expect(error, JSON.stringify(value)).to.be.instanceOf(Error);
      expect((error as Error).message, JSON.stringify(value)).to.contain('rateLimit');
    }
  });

  for (const [controller, method, name] of GROUPS) {
    it(`${name}: request ${DEFAULTS[name].limit + 1} of one principal answers 429 with Retry-After and no X-RateLimit-*; another principal passes`, async () => {
      const m = await mounted(controller, method);
      const refused = await exhaust(m, DEFAULTS[name].limit, signedIn(ALICE));

      expect(refused.status).to.eq(429);
      expect(JSON.stringify(refused.body)).to.eq(JSON.stringify(TOO_MANY));
      expect(refused.set, 'nothing set on res').to.deep.eq({});
      expect(Object.keys(refused.answerHeaders ?? {})).to.deep.eq(['Retry-After']);
      expect(Number(refused.answerHeaders?.['Retry-After'])).to.be.within(1, DEFAULTS[name].windowSeconds);
      expect((await m.hit(signedIn(BOB))).passed).to.eq(true);
    });
  }

  it('authz.http.rateLimit.<name>.headers: true turns the X-RateLimit-* headers on', async () => {
    const [controller, method, name] = GROUPS[0];
    const m = await mounted(controller, method, nest(`authz.http.rateLimit.${name}`, { limit: 2, headers: true }));
    const counted = await m.hit(signedIn(ALICE));
    expect(counted.passed).to.eq(true);
    expect([counted.set['X-RateLimit-Limit'], counted.set['X-RateLimit-Remaining']]).to.deep.eq(['2', '1']);
    const refused = await exhaust(m, 1, signedIn(ALICE));
    expect(refused.status).to.eq(429);
    expect(refused.set['X-RateLimit-Limit']).to.eq('2');
    expect(Number(refused.set['Retry-After'])).to.be.within(1, DEFAULTS[name].windowSeconds);
  });

  it('authz.http.rateLimit.<name> overrides the default; unset keys keep it', async () => {
    const [controller, method, name] = GROUPS[0];
    const m = await mounted(controller, method, nest(`authz.http.rateLimit.${name}`, { limit: 1 }));
    expect([m.mw.limit, m.mw.windowSeconds, m.mw.by]).to.deep.eq([1, DEFAULTS[name].windowSeconds, 'principal']);
    expect((await exhaust(m, 1, signedIn(ALICE))).status).to.eq(429);
  });

  it('false takes the limit off the route', async () => {
    const [controller, method, name] = GROUPS[0];
    const m = await mounted(controller, method, nest(`authz.http.rateLimit.${name}`, false));
    expect(m.mw.isEnabled(routeOf(controller, method), CONTROLLER)).to.eq(false);
    for (let i = 0; i < DEFAULTS[name].limit + 2; i++) expect((await m.hit(signedIn(ALICE))).passed).to.eq(true);
  });
});
