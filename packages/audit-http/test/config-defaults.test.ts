import * as chai from 'chai';
import 'mocha';
import '@spinajs/log';
import { configurationViolations, createTestApp } from '@spinajs/testing';

import { DEFAULT_ABORT_WAIT_MS, DEFAULT_AUDIT_REDACT, DEFAULT_MAX_BODY_BYTES } from '../src/index.js';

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
