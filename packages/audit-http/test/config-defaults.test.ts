import * as chai from 'chai';
import 'mocha';
import { DI } from '@spinajs/di';
import '@spinajs/log';
import { configurationViolations, createTestApp } from '@spinajs/testing';

import { AUDIT_HTTP_CONFIGURATION_SCHEMA, DEFAULT_ABORT_WAIT_MS, DEFAULT_AUDIT_REDACT, DEFAULT_MAX_BODY_BYTES, AuditHttpConfigBootstrapper } from '../src/index.js';

const expect = chai.expect;

const DEFAULTS = { redact: ['password', 'token', 'secret', 'authorization', 'cookie', 'card'], includeBody: true, maxBodyBytes: 16384, trail: 'default', abortWaitMs: 30000, rules: [] };

async function auditHttpOf(config: Record<string, unknown>): Promise<unknown> {
  const app = await createTestApp({ bootstrap: false, config });
  try {
    return app.config.get(['audit', 'http']);
  } finally {
    await app.dispose();
  }
}

describe('audit-http configuration defaults', function () {
  this.timeout(15000);

  it('come from the schema and pass it unchanged', async () => {
    expect(await auditHttpOf({})).to.deep.eq(DEFAULTS);
    expect(await auditHttpOf({ audit: { http: DEFAULTS } })).to.deep.eq(DEFAULTS);
  });

  it('refuses a rule whose match is not <METHOD or *> <path pattern>, whose action or trail is blank, or that sets neither', async () => {
    const refused = (rule: Record<string, unknown>): Promise<string[]> => configurationViolations({ config: { audit: { http: { rules: [rule] } } } });
    for (const match of ['DELETE', 'DELETE /a /b', '   ']) expect(await refused({ match, trail: 't' }), match).to.include('audit.http.rules.0.match');
    expect(await refused({ match: 'DELETE /a', trail: ' ' })).to.include('audit.http.rules.0.trail');
    expect(await refused({ match: 'DELETE /a', action: '' })).to.include('audit.http.rules.0.action');
    expect(await refused({ match: 'DELETE /a' })).to.include('audit.http.rules.0');
    expect(await refused({ match: ' * /admin/** ', action: 'admin' })).to.deep.eq([]);
  });

  it('are the exported ones', () => {
    expect(DEFAULTS).to.deep.include({ redact: DEFAULT_AUDIT_REDACT, maxBodyBytes: DEFAULT_MAX_BODY_BYTES, abortWaitMs: DEFAULT_ABORT_WAIT_MS });
  });
});

describe('AuditHttpConfigBootstrapper', () => {
  const SCHEMAS = '__configurationSchema__';
  const schemas = (): object[] => DI.get(Array.ofType<object>(SCHEMAS)) ?? [];

  it('registers the schema again after the import-time registration is gone', () => {
    const saved = [...schemas()];
    DI.uncache(SCHEMAS);
    try {
      expect(schemas()).to.not.include(AUDIT_HTTP_CONFIGURATION_SCHEMA);
      new AuditHttpConfigBootstrapper().bootstrap();
      expect(schemas()).to.include(AUDIT_HTTP_CONFIGURATION_SCHEMA);
    } finally {
      DI.uncache(SCHEMAS);
      for (const other of saved) DI.register(other).asValue(SCHEMAS);
    }
  });
});
