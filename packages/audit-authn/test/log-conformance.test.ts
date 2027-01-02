import assert from 'node:assert/strict';
import { inspect } from 'node:util';
import 'mocha';
import { UnsupportedConfig, bites, fakeSeedPort, runAuthnBehaviour } from '@spinajs/authn-testing';
import type { Harness, HarnessContext } from '@spinajs/authn-testing';
import { DI } from '@spinajs/di';
import { Log } from '@spinajs/log';

import { createLoginApp } from './login-app.js';

/** `logs` is every field of every entry any logger wrote during the case. The trail rejects, so each line is written before the login answers. */
const logTrailHarness =
  (audit: Record<string, unknown>) =>
  async (ctx: HarnessContext): Promise<Harness> => {
    if (Object.keys(ctx.config).length > 0) throw new UnsupportedConfig(Object.keys(ctx.config));
    const app = await createLoginApp(audit);
    const lines = (): string[] => {
      const entries = app.logs().map((e) => e.Variables);
      // The case counts the lines of every logger, so it would also pass on lines the recorder did not write.
      assert.ok(
        entries.some((v) => v.kind === 'security' && v.action === 'login' && v.outcome === 'failed'),
        'the recorder logged no failed login',
      );
      return entries.map((v) => inspect(v, { depth: Infinity, breakLength: Infinity }));
    };
    return { service: app.service, seed: fakeSeedPort(app.identities, app.passwords), logs: { lines }, dispose: () => app.dispose() };
  };

const securityTrail = logTrailHarness({ trails: { security: { onFailure: 'reject' } } });

/** Mutant: the login of each password attempt also lands in a log line. */
const logsTheLogin = async (ctx: HarnessContext): Promise<Harness> => {
  const harness = await securityTrail(ctx);
  const service = harness.service!;
  const authenticate = service.authenticate.bind(service);
  const log = DI.resolve(Log, ['authn']);
  service.authenticate = (credentials, context) => {
    if (credentials.kind === 'password') log.warn(`login attempt of ${String(credentials.login)}`);
    return authenticate(credentials, context);
  };
  return harness;
};

describe('audit-authn conformance', function () {
  this.timeout(60_000);

  runAuthnBehaviour(['A21'], securityTrail, { title: 'A21/log: the built-in security trail', facets: ['A21/log'], claim: ['A21/log'] });

  runAuthnBehaviour(['A21'], logTrailHarness({ trails: { plain: { store: 'LogAuditStore', hash: [], onFailure: 'reject' } }, authn: { trail: 'plain' } }), {
    title: 'A21/log: a log trail with an empty hash list',
    facets: ['A21/log'],
    claim: ['A21/log'],
  });

  it('a log line that holds the login fails SR-19', () => bites('A21 SR-19 failed logins log no login string', securityTrail, logsTheLogin));
});
