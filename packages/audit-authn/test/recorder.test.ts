import assert from 'node:assert/strict';
import 'mocha';
import { AuditConfigError, AuditWriteFailed } from '@spinajs/audit';
import type { StoredAuditEvent } from '@spinajs/audit';
import { MemoryAuditStore } from '@spinajs/audit/testing';
import { AuthnAudit } from '@spinajs/authn/audit';
import { AuthnListenerFailed } from '@spinajs/authn/contracts';
import type { AuthnEvent } from '@spinajs/authn/contracts';
import { Configuration } from '@spinajs/configuration';
import '@spinajs/log';
import type { MemoryTarget } from '@spinajs/log';
import { configurationOf, createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';

// No Bootstrapper runs here, and the @spinajs/authn root registers its schema only in one.
import '@spinajs/authn/register-schema';
import { AuthnAuditRecorder } from '../src/index.js';
import { securityInput } from '../src/security-event.js';

const AT = new Date('2026-11-16T10:00:00Z');
const IDENTITY = { type: 'user', id: 'u-1' };

const event = (over: Partial<AuthnEvent> = {}): AuthnEvent => ({
  type: 'login',
  outcome: 'failure',
  at: AT,
  identity: IDENTITY,
  actor: { type: 'user', id: 'admin-1' },
  strategy: 'local',
  reason: 'invalid_credentials',
  ip: '203.0.113.7',
  userAgent: 'curl/8',
  session: 'h-1',
  data: { step: 'password' },
  ...over,
});

const TRAILS = {
  // the built-in security trail, with its hash list, on a store the test can read
  security: { store: 'MemoryAuditStore' },
  logins: { store: 'MemoryAuditStore' },
  strict: { store: 'MemoryAuditStore', onFailure: 'reject', retry: { attempts: 1 } },
  omitted: { store: 'MemoryAuditStore', omit: ['data.identity'] },
  masked: { store: 'MemoryAuditStore', mask: ['data.identity'] },
  id_hashed: { store: 'MemoryAuditStore', hash: ['data.identity.id'] },
  all_hashed: { store: 'MemoryAuditStore', hash: ['data.*'] },
  ip_hashed: { store: 'MemoryAuditStore', hash: ['data.ip'] },
  plain_log: { store: 'LogAuditStore', hash: [] },
  unstored: { store: 'NoSuchAuditStore' },
};

describe('securityInput', () => {
  it('maps every field of an AuthnEvent', () => {
    assert.deepStrictEqual(securityInput(event(), true), {
      kind: 'security',
      action: 'login',
      outcome: 'failed',
      at: AT,
      subject: { type: 'user', id: 'u-1' },
      data: {
        strategy: 'local',
        reason: 'invalid_credentials',
        session: 'h-1',
        ip: '203.0.113.7',
        userAgent: 'curl/8',
        identity: { type: 'user', id: 'u-1' },
        actor: { type: 'user', id: 'admin-1' },
        detail: { step: 'password' },
      },
    });
  });

  it('leaves out what the event does not carry, never writes free text that holds an @, and cuts a long user agent', () => {
    assert.deepStrictEqual(securityInput({ type: 'logout', outcome: 'success', at: AT, strategy: 'ada@example.test' }, true), { kind: 'security', action: 'logout', outcome: 'ok', at: AT, data: { strategy: '?' } });
    assert.strictEqual(String(securityInput(event({ userAgent: 'x'.repeat(400) }), true).data?.userAgent).length, 255);
  });

  it('names no subject the trail could not store, and keeps the identity in data', () => {
    const identity = { type: 'user', id: 'x'.repeat(256) };
    const input = securityInput(event({ identity }), true);

    assert.strictEqual(input.subject, undefined);
    assert.deepStrictEqual([input.data?.identity, input.data?.subjectOmitted], [identity, true]);
  });
});

describe('AuthnAuditRecorder', function () {
  this.timeout(20000);

  let app: TestApp | undefined;

  afterEach(async () => {
    await app?.dispose();
    app = undefined;
  });

  beforeEach(() => MemoryAuditStore.clear());

  async function appWith(trail: string): Promise<TestApp> {
    app = await createTestApp({
      bootstrap: false,
      config: {
        audit: { trails: TRAILS, authn: { trail } },
        logger: { targets: [{ name: 'Memory', type: 'MemoryTarget' }], rules: [{ name: '*', level: 'trace', target: 'Memory' }] },
      },
    });
    return app;
  }

  /** Publishes the events as the login flow does; answers what the trail stored. */
  async function publish(trail: string, ...events: AuthnEvent[]): Promise<readonly StoredAuditEvent[]> {
    const audit = await (await appWith(trail)).resolve(AuthnAudit);
    for (const e of events) await audit.publish(e);
    await audit.settled();
    return MemoryAuditStore.events(trail);
  }

  it('on the built-in security trail records an event with every identifier hashed and no subject', async () => {
    const [stored] = await publish('security', event());

    assert.deepStrictEqual([stored.kind, stored.action, stored.outcome, stored.subject], ['security', 'login', 'failed', undefined]);
    assert.strictEqual(stored.at.getTime(), AT.getTime());
    const { identity, strategy, reason, userAgent, subjectOmitted } = stored.data;
    assert.strictEqual(typeof identity, 'string');
    assert.deepStrictEqual([strategy, reason, userAgent, subjectOmitted], ['local', 'invalid_credentials', 'curl/8', true]);
    for (const raw of ['u-1', 'admin-1', '203.0.113.7', 'h-1']) assert.ok(!JSON.stringify(stored).includes(raw), raw);
  });

  for (const trail of ['logins', 'ip_hashed']) {
    it(`names the identity as the subject on a trail whose rules leave it alone (${trail})`, async () => {
      const [stored] = await publish(trail, event());

      assert.deepStrictEqual([stored.subject, stored.data.identity, stored.data.subjectOmitted], [IDENTITY, IDENTITY, undefined]);
      assert.deepStrictEqual(MemoryAuditStore.events('security'), []);
    });
  }

  for (const trail of ['omitted', 'masked', 'id_hashed', 'all_hashed']) {
    it(`names no subject on a trail that drops the identity (${trail}), so the id is nowhere in clear`, async () => {
      const [stored] = await publish(trail, event());

      assert.deepStrictEqual([stored.subject, stored.data.subjectOmitted !== undefined], [undefined, true]);
      assert.ok(!JSON.stringify(stored).includes('u-1'));
    });
  }

  it('on a log trail with no hash list, still hashes an id that may be an email and leaves out what the log never carried', async () => {
    const ada = { type: 'user', id: 'ada@example.test' };
    await publish('plain_log', event({ identity: ada }), event({ actor: ada }), event());

    const records = (await app!.resolve<MemoryTarget>('MemoryTarget')).getRecords();
    const lines = records.map((r) => r.Variables).filter((v) => v.logger === 'audit.plain_log');
    assert.deepStrictEqual(
      lines.map((v) => v.subject),
      [undefined, 'user:u-1', 'user:u-1'],
    );
    assert.ok(!JSON.stringify(lines).includes(ada.id));
    for (const line of lines) {
      const data = JSON.parse(String(line.data)) as Record<string, unknown>;
      assert.deepStrictEqual([data.strategy, data.userAgent, data.detail], ['local', undefined, undefined]);
    }
  });

  it('records for a child container into the trail of its own configuration', async () => {
    const { container } = await appWith('logins');
    await container.resolve(AuthnAuditRecorder);
    const child = container.child();
    try {
      child.register(configurationOf({ audit: { trails: TRAILS, authn: { trail: 'ip_hashed' } } })).as(Configuration);
      await child.resolve(Configuration);
      const audit = await child.resolve(AuthnAudit);
      await audit.publish(event());
      await audit.settled();
    } finally {
      await child.dispose();
    }

    assert.deepStrictEqual([MemoryAuditStore.events('ip_hashed').length, MemoryAuditStore.events('logins').length], [1, 0]);
  });

  for (const trail of ['nope', 'unstored']) {
    it(`fails the boot, not every login, on a trail that cannot record (${trail})`, async () => {
      const booted = await appWith(trail);

      await assert.rejects(booted.resolve(AuthnAudit), AuditConfigError);
    });
  }

  it('is blocking exactly when its trail rejects', async () => {
    const { config, container } = await appWith('logins');
    const recorder = await container.resolve(AuthnAuditRecorder);
    assert.strictEqual(recorder.blocking, false);

    config.set('audit.authn.trail', 'strict');
    assert.strictEqual(recorder.blocking, true);
  });

  it('stops a success event its trail cannot take, with what the store said', async () => {
    const { config, container } = await appWith('strict');
    const audit = await container.resolve(AuthnAudit);
    const stopped = (reason: abstract new (...args: never[]) => Error) => (err: unknown) => err instanceof AuthnListenerFailed && err.inner instanceof reason;

    MemoryAuditStore.failNext(1);
    await assert.rejects(audit.publish(event({ outcome: 'success' })), stopped(AuditWriteFailed));

    config.set('audit.authn.trail', 'nope');
    await assert.rejects(audit.publish(event({ outcome: 'success' })), stopped(AuditConfigError));
    assert.deepStrictEqual(MemoryAuditStore.events('strict'), []);
  });
});
