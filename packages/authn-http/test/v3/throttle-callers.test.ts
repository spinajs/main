import 'mocha';
import { expect } from 'chai';
import { spawnSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const PKG_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

// The services have the throttle injected; the IP gate and the controllers reach it when a request comes.
const PROCESS = `
  const [order, service] = process.argv.slice(1);
  for (const name of order.split(',')) await import(name);
  await import('@spinajs/orm-sqlite');
  const { migrateTestDatabase } = await import('@spinajs/orm/testing');
  const { DI } = await import('@spinajs/di');
  const { Configuration, FrameworkConfiguration } = await import('@spinajs/configuration');
  const { DefaultAuthnService, IdentityStore, PasskeyService, PasswordCredentialStore, PrincipalFactory, SessionIssuer } = await import('@spinajs/authn');
  const { AuthnThrottle } = await import('@spinajs/authn/throttle');
  const { AuthnIpThrottleMiddleware } = await import('./lib/middleware/ip-throttle.js');
  const { AuthnPasskeyController } = await import('./lib/v3/controllers/AuthnPasskeyController.js');
  const { AuthnRegistrationController } = await import('./lib/v3/controllers/AuthnRegistrationController.js');
  const { LocalPasswordService } = await import('@spinajs/authn-local');
  const { DefaultKeyRegistry } = await import('@spinajs/authn-keys');
  const { TotpService } = await import('@spinajs/authn-totp');
  const { FakeIdentityStore, MemoryPasswordCredentialStore, MemorySessionIssuer, RecordingPrincipalFactory } = await import('@spinajs/authn-testing');
  class CallersConfiguration extends FrameworkConfiguration {
    constructor() { super(); this.Env = 'test'; }
    loadSources() { this.Sources = []; }
    onLoad() {
      return {
        db: { DefaultConnection: 'order', Connections: [{ Driver: 'orm-driver-sqlite', Filename: ':memory:', Name: 'order', Migration: { Table: 'orm_migrations' } }] },
        authn: { strategies: [] },
        http: { cookie: { secret: 'throttle-callers-cookie-secret-0123456789' } },
        ...(service ? { throttle: { service } } : {}),
      };
    }
  }
  DI.register(CallersConfiguration).as(Configuration);
  const kit = [[FakeIdentityStore, IdentityStore], [MemoryPasswordCredentialStore, PasswordCredentialStore], [RecordingPrincipalFactory, PrincipalFactory], [MemorySessionIssuer, SessionIssuer]];
  for (const [fake, type] of kit) DI.register(fake).as(type);
  DI.register(() => ({})).as(PasskeyService);
  await DI.resolve(Configuration);
  await migrateTestDatabase();
  const throttle = await DI.resolve(AuthnThrottle);
  const shared = {};
  for (const type of [LocalPasswordService, DefaultAuthnService, TotpService, DefaultKeyRegistry]) shared[type.name] = (await DI.resolve(type)).Throttle === throttle;
  let caller = 'AuthnIpThrottleMiddleware';
  throttle.attempt = async () => { shared[caller] = true; return { allowed: false, retryAfterSeconds: 1 }; };
  const gate = await DI.resolve(AuthnIpThrottleMiddleware, ['login', () => undefined, 'count']);
  await gate.onBefore({ req: { headers: {}, storage: { ClientIp: '192.0.2.7' } } });
  const client = { ip: '192.0.2.7', now: new Date() };
  caller = 'AuthnPasskeyController';
  await (await DI.resolve(AuthnPasskeyController)).challenge(client);
  caller = 'AuthnRegistrationController';
  await (await DI.resolve(AuthnRegistrationController)).register({ login: 'a', email: 'a@example.test', password: 'p' }, client);
  console.log(JSON.stringify({ shared, store: throttle.Store.constructor.name }));
  process.exit(0);
`;

function run(order: readonly string[], service: string): unknown {
  const env = { ...process.env, NODE_OPTIONS: '' };
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', PROCESS, order.join(','), service], { cwd: PKG_ROOT, encoding: 'utf8', env });
  expect(r.status, r.stderr).to.eq(0);
  return JSON.parse(r.stdout.trim().split(/\r?\n/).pop()!);
}

describe('one AuthnThrottle and one store for every caller', function () {
  this.timeout(120000);
  const shared = { LocalPasswordService: true, DefaultAuthnService: true, TotpService: true, DefaultKeyRegistry: true, AuthnIpThrottleMiddleware: true, AuthnPasskeyController: true, AuthnRegistrationController: true };
  for (const order of [['@spinajs/authn', '@spinajs/authn-orm'], ['@spinajs/authn-orm', '@spinajs/authn']]) {
    it(`${order[0].replace('@spinajs/', '')} first: over the shared store, or the one throttle.service names`, () => {
      expect(run(order, '')).to.deep.eq({ shared, store: 'DbThrottleStore' });
      expect(run(order, 'MemoryThrottleStore')).to.deep.eq({ shared, store: 'MemoryThrottleStore' });
    });
  }
});
