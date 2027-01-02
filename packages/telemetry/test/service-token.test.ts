import 'mocha';
import { expect } from 'chai';
import { GLOBAL } from '@spinajs/authz';
import { ConfigRoleStore, assignmentProblem, compileRoles } from '@spinajs/authz-rbac';
import { ConfigVar, ConfigVarProtocol } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import type { Request } from '@spinajs/http';
import { bindConfiguration, testHost } from '@spinajs/authz-testing';

import fragment from '../src/config/telemetry.js';
import { TELEMETRY_CONFIGURATION_SCHEMA, TelemetryTokenSource } from '../src/index.js';
import { TEST_TOKEN } from './common.js';
import { startApp, stopApp } from './support/app.js';
import type { TestApp } from './support/app.js';
import { bootChild, disposeChildren } from './support/child-config.js';
import { registerHeaderSource } from './support/principals.js';

const GUARDED = ['metrics', 'stats', 'timeline', 'routes', 'perf'] as const;
const PROBES = ['health', 'ready'] as const;
const path = (endpoint: string) => (endpoint === 'metrics' ? '/metrics' : `/telemetry/${endpoint}`);

describe('telemetry configuration and its fragment', () => {
  afterEach(disposeChildren);

  it('guards the data endpoints with AccessPolicy and telemetry:read, and leaves the probes public', async () => {
    const { config } = await bootChild({}, TELEMETRY_CONFIGURATION_SCHEMA);
    const { policies, permissions } = config.get<{ policies: Record<string, string>; permissions: Record<string, string> }>('telemetry.auth');
    for (const endpoint of GUARDED) {
      expect(policies[endpoint], endpoint).to.eq('AccessPolicy');
      expect(permissions[endpoint], endpoint).to.eq('telemetry:read');
    }
    for (const endpoint of PROBES) {
      expect(policies[endpoint], endpoint).to.eq('PublicPolicy');
      expect(permissions, endpoint).to.not.have.property(endpoint);
    }
  });

  it('registers telemetry:read and grants it to service:telemetry through the telemetry role', () => {
    expect(fragment.authz.permissions['telemetry:read'].description).to.be.a('string').and.not.empty;
    expect(fragment.authz.rbac.roles.telemetry.grants).to.deep.eq(['telemetry:read']);
    expect(fragment.authz.rbac.serviceRoles).to.deep.eq({ 'service:telemetry': ['telemetry'] });
  });

  it('defines a telemetry role RBAC can assign at GLOBAL, as serviceRoles needs', async () => {
    const { child } = await bootChild({ authz: fragment.authz });
    const { roles, ladders } = await bindConfiguration(new ConfigRoleStore(), child).load();
    expect(assignmentProblem(compileRoles(roles, ladders), 'telemetry', GLOBAL)).to.eq(undefined);
  });
});

class LazyVar extends ConfigVar {
  public toString(): string {
    return 'lazy';
  }
}

class LazyProtocol extends ConfigVarProtocol {
  public get Protocol(): string {
    return 'lazy://';
  }
  public getVar(): Promise<ConfigVar> {
    return Promise.resolve(new LazyVar(() => 'secret'));
  }
}

describe('TelemetryTokenSource', () => {
  afterEach(disposeChildren);

  const boot = async (token: string) => {
    const { child, config } = await bootChild({ telemetry: { auth: { token } } }, TELEMETRY_CONFIGURATION_SCHEMA);
    child.register(TelemetryTokenSource).asSelf();
    const source = child.resolve(TelemetryTokenSource);
    return { config, ask: (headers: Record<string, string | string[]>) => source.authenticate({ headers } as unknown as Request) };
  };
  const forms = (token: string): Record<string, string>[] => [{ 'x-metrics-token': token }, { authorization: `Bearer ${token}` }];

  it('answers an unauthenticated service:telemetry for the token on either header', async () => {
    const { ask } = await boot('secret');
    for (const headers of forms('secret')) {
      expect(await ask(headers), JSON.stringify(headers)).to.deep.eq({ type: 'service', id: 'telemetry', authenticated: false, source: 'service', attributes: {} });
    }
  });

  it('answers null for a wrong token, a token without its scheme and a missing header', async () => {
    const { ask } = await boot('secret');
    for (const headers of [...forms('secreT'), ...forms('secret-and-more'), { authorization: 'secret' }, { 'x-metrics-token': 'Bearer secret' }, { 'x-metrics-token': ['secret'] }, {}]) {
      expect(await ask(headers), JSON.stringify(headers)).to.eq(null);
    }
  });

  it('answers null to every header while the token is empty', async () => {
    const { ask } = await boot('');
    for (const headers of [...forms(''), {}]) expect(await ask(headers), JSON.stringify(headers)).to.eq(null);
  });

  it('follows the configuration: a changed token at once, the configured one after load()', async () => {
    const { config, ask } = await boot('first');
    const admitted = async (token: string) => (await Promise.all(forms(token).map(ask))).map((p) => p?.id ?? null);

    config.set('telemetry.auth.token', 'second');
    expect(await admitted('second')).to.deep.eq(['telemetry', 'telemetry']);
    expect(await admitted('first')).to.deep.eq([null, null]);

    await config.load();
    expect(await admitted('first')).to.deep.eq(['telemetry', 'telemetry']);
    expect(await admitted('second')).to.deep.eq([null, null]);
  });

  it('answers null for a token that is not loaded yet', async () => {
    const source = new TelemetryTokenSource();
    Object.defineProperty(source, 'Token', { value: 'aws-secrets://prod/metrics-token' });
    for (const headers of forms('aws-secrets://prod/metrics-token')) {
      expect(await source.authenticate({ headers } as unknown as Request), JSON.stringify(headers)).to.eq(null);
    }
  });

  it('answers for the string of a protocol that returns a ConfigVar, and null for the ConfigVar itself', async () => {
    DI.register(LazyProtocol).as(ConfigVarProtocol);
    try {
      const { ask } = await boot('lazy://token');
      for (const headers of forms('secret')) expect(await ask(headers), JSON.stringify(headers)).to.include({ id: 'telemetry' });
    } finally {
      DI.unregister(LazyProtocol);
      DI.uncache(LazyProtocol);
      DI.uncache(ConfigVarProtocol);
    }

    const source = new TelemetryTokenSource();
    const value = await new LazyProtocol().getVar();
    Object.defineProperty(source, 'Token', { value });
    for (const headers of forms('lazy')) {
      expect(await source.authenticate({ headers } as unknown as Request), JSON.stringify(headers)).to.eq(null);
    }
  });
});

describe('telemetry endpoints on authz', function () {
  this.timeout(30000);

  const sameLength = 'x'.repeat(TEST_TOKEN.length);

  describe('with the RBAC model and the fragment config', () => {
    let app: TestApp;
    let unregisterSource: () => void;

    before(async () => {
      unregisterSource = registerHeaderSource();
      app = await startApp({ rbac: true });
    });

    after(async () => {
      await stopApp();
      unregisterSource?.();
    });

    const get = (endpoint: string, headers: Record<string, string> = {}) => {
      let r = app.request().get(path(endpoint)).set('Accept', 'application/json');
      for (const [name, value] of Object.entries(headers)) r = r.set(name, value);
      return r;
    };

    it('answers 401 without credentials', async () => {
      for (const endpoint of GUARDED) {
        const res = await get(endpoint);
        expect(res.status, endpoint).to.eq(401);
        expect(res.body, endpoint).to.deep.include({ error: 'unauthenticated' });
      }
    });

    it('answers 401 for a wrong token of the same length or another length, on either header', async () => {
      for (const wrong of [sameLength, 'nope', `${TEST_TOKEN}-and-more`]) {
        for (const headers of [{ 'x-metrics-token': wrong }, { authorization: `Bearer ${wrong}` }] as Record<string, string>[]) {
          const res = await get('stats', headers);
          expect(res.status, JSON.stringify(headers)).to.eq(401);
        }
      }
    });

    it('answers 200 for the token on x-metrics-token', async () => {
      for (const endpoint of GUARDED) {
        expect((await get(endpoint, { 'x-metrics-token': TEST_TOKEN })).status, endpoint).to.eq(200);
      }
    });

    it('answers 200 for the token as Authorization: Bearer', async () => {
      for (const endpoint of GUARDED) {
        expect((await get(endpoint, { authorization: `Bearer ${TEST_TOKEN}` })).status, endpoint).to.eq(200);
      }
    });

    it('answers 200 for a rotated token without a restart, and 401 for the old one', async () => {
      testHost.config().set('telemetry.auth.token', 'rotated');
      try {
        for (const headers of [{ 'x-metrics-token': 'rotated' }, { authorization: 'Bearer rotated' }] as Record<string, string>[]) {
          expect((await get('stats', headers)).status, JSON.stringify(headers)).to.eq(200);
        }
        expect((await get('stats', { 'x-metrics-token': TEST_TOKEN })).status).to.eq(401);
      } finally {
        testHost.config().set('telemetry.auth.token', TEST_TOKEN);
      }
    });

    it('answers 403 naming telemetry:read to a principal without the permission', async () => {
      const res = await get('stats', { 'x-user': 'alice' });
      expect(res.status).to.eq(403);
      expect(res.body).to.deep.include({ error: 'forbidden', permission: 'telemetry:read' });
    });

    it('leaves the probes open without credentials', async () => {
      expect((await get('health')).status).to.eq(200);
      // A stub check another suite registered may still be down: 503 is an answer, not a refusal.
      expect([200, 503]).to.include((await get('ready')).status);
    });
  });

  describe('with an explicit telemetry entry in authz.http.services', () => {
    let app: TestApp;

    before(async () => {
      app = await startApp({ rbac: true, config: { 'authz.http.services': [{ name: 'telemetry', header: 'x-scrape', token: 'scrape-token-456' }] } });
    });

    after(async () => {
      await stopApp();
    });

    it('accepts the explicit entry and telemetry.auth.token side by side', async () => {
      const get = (name: string, value: string) => app.request().get('/telemetry/stats').set('Accept', 'application/json').set(name, value);
      expect((await get('x-scrape', 'scrape-token-456')).status).to.eq(200);
      expect((await get('x-metrics-token', TEST_TOKEN)).status).to.eq(200);
      expect((await get('x-metrics-token', 'scrape-token-456')).status).to.eq(401);
    });
  });

  describe('with an empty telemetry.auth.token', () => {
    let app: TestApp;

    before(async () => {
      app = await startApp({ rbac: true, config: { 'telemetry.auth.token': '' } });
    });

    after(async () => {
      await stopApp();
    });

    it('answers 401 to an empty token', async () => {
      for (const headers of [{ 'x-metrics-token': '' }, { authorization: 'Bearer ' }] as Record<string, string>[]) {
        expect((await app.request().get('/telemetry/stats').set('Accept', 'application/json').set(headers)).status, JSON.stringify(headers)).to.eq(401);
      }
    });
  });

  describe('without authz-rbac', () => {
    let app: TestApp;

    before(async () => {
      app = await startApp();
    });

    after(async () => {
      await stopApp();
    });

    it('boots with the fragment config: the probes answer and no model grants the token', async () => {
      expect((await app.request().get('/telemetry/health').set('Accept', 'application/json')).status).to.eq(200);
      const res = await app.request().get('/telemetry/stats').set('Accept', 'application/json').set('x-metrics-token', TEST_TOKEN);
      expect(res.status).to.eq(403);
      expect(res.body).to.deep.include({ error: 'forbidden', permission: 'telemetry:read' });
    });
  });
});
