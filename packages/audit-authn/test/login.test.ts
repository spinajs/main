import assert from 'node:assert/strict';
import 'mocha';
import { MemoryAuditStore } from '@spinajs/audit/testing';
import { AuthnListenerFailed } from '@spinajs/authn';
import type { AuthnContext, Credentials, IdentityRef } from '@spinajs/authn';
import { fakeSeedPort } from '@spinajs/authn-testing';

import { createLoginApp } from './login-app.js';
import type { LoginApp } from './login-app.js';

const LOGIN = 'owner@example.test';
const pw = (password: string): Credentials => ({ kind: 'password', login: LOGIN, password });
const ctx = (): AuthnContext => ({ now: new Date('2026-11-16T10:00:00Z'), ip: '192.0.2.47', purpose: 'login' });

describe('a login on a rejecting security trail', function () {
  this.timeout(60_000);

  let app: LoginApp;
  let owner: IdentityRef;

  beforeEach(async () => {
    MemoryAuditStore.clear();
    app = await createLoginApp({ trails: { strict: { store: 'MemoryAuditStore', onFailure: 'reject', retry: { attempts: 2, delay: '1ms' } } }, authn: { trail: 'strict' } });
    owner = await fakeSeedPort(app.identities, app.passwords).user({ login: LOGIN, password: 'right' });
  });

  afterEach(() => app.dispose());

  it('records the login and issues the session when the store answers', async () => {
    const result = await app.service.authenticate(pw('right'), ctx());

    assert.strictEqual(result.status, 'success');
    assert.strictEqual((await app.sessions.list(owner)).length, 1);
    assert.deepStrictEqual(
      MemoryAuditStore.events('strict').map((e) => [e.action, e.outcome]),
      [
        ['login', 'ok'],
        ['session.issue', 'ok'],
      ],
    );
  });

  it('fails the login with a 503 and leaves no session when the store is down, and records the refusal once it is back', async () => {
    MemoryAuditStore.failNext(2);

    await assert.rejects(app.service.authenticate(pw('right'), ctx()), (err) => err instanceof AuthnListenerFailed && err.status === 503);

    assert.strictEqual((await app.sessions.list(owner)).length, 0);
    assert.deepStrictEqual(
      MemoryAuditStore.events('strict').map((e) => [e.action, e.outcome, e.data.reason]),
      [['login', 'failed', 'listener_failed']],
    );
  });

  it('a wrong password answers its failure while the store is down, without a 503', async () => {
    MemoryAuditStore.failNext(2);

    const result = await app.service.authenticate(pw('wrong'), ctx());

    assert.strictEqual(result.status, 'failure');
    assert.deepStrictEqual(
      app.logs().flatMap(({ Variables: v }) => (v.listener === undefined ? [] : [[v.listener, v.eventType, v.errorClass]])),
      [['AuthnAuditRecorder', 'login', 'AuditWriteFailed']],
    );
    assert.deepStrictEqual(MemoryAuditStore.events('strict'), []);
  });
});

describe('a login on the shipped configuration', function () {
  this.timeout(60_000);

  it('a wrong password leaves one line on the security log, without the login', async () => {
    const app = await createLoginApp({});
    try {
      await fakeSeedPort(app.identities, app.passwords).user({ login: LOGIN, password: 'right' });
      assert.strictEqual((await app.service.authenticate(pw('wrong'), ctx())).status, 'failure');
      await app.settled();

      const lines = app.logs().filter(({ Variables: v }) => v.logger === 'audit.security');
      assert.deepStrictEqual(
        lines.map(({ Variables: v }) => [v.kind, v.action, v.outcome]),
        [['security', 'login', 'failed']],
      );
      assert.ok(!JSON.stringify(lines).includes(LOGIN));
    } finally {
      await app.dispose();
    }
  });
});
