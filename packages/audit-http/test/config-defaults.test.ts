import * as chai from 'chai';
import 'mocha';
import '@spinajs/log';
import { configurationViolations, createTestApp } from '@spinajs/testing';

import shipped from '../src/config/audit-http.js';
import { DEFAULT_ABORT_WAIT_MS, DEFAULT_AUDIT_REDACT, DEFAULT_MAX_BODY_BYTES } from '../src/index.js';

const expect = chai.expect;

async function auditHttpOf(config: Record<string, unknown>): Promise<unknown> {
  const app = await createTestApp({ bootstrap: false, config });
  try {
    return app.config.get(['audit', 'http']);
  } finally {
    await app.dispose();
  }
}

describe('audit-http shipped config', function () {
  this.timeout(15000);

  it('holds the schema defaults, and passes the schema unchanged', async () => {
    expect(await auditHttpOf({})).to.deep.eq(shipped.audit.http);
    expect(await auditHttpOf({ audit: shipped.audit })).to.deep.eq(shipped.audit.http);
  });

  it('refuses a rule whose match is not <METHOD or *> <path pattern>, whose action or trail is blank, or that sets neither', async () => {
    const refused = (rule: Record<string, unknown>): Promise<string[]> => configurationViolations({ config: { audit: { http: { rules: [rule] } } } });
    for (const match of ['DELETE', 'DELETE /a /b', '   ']) expect(await refused({ match, trail: 't' }), match).to.include('audit.http.rules.0.match');
    expect(await refused({ match: 'DELETE /a', trail: ' ' })).to.include('audit.http.rules.0.trail');
    expect(await refused({ match: 'DELETE /a', action: '' })).to.include('audit.http.rules.0.action');
    expect(await refused({ match: 'DELETE /a' })).to.include('audit.http.rules.0');
    expect(await refused({ match: ' * /admin/** ', action: 'admin' })).to.deep.eq([]);
  });

  it('holds the exported defaults', () => {
    expect(shipped.audit.http).to.deep.include({ redact: DEFAULT_AUDIT_REDACT, maxBodyBytes: DEFAULT_MAX_BODY_BYTES, abortWaitMs: DEFAULT_ABORT_WAIT_MS });
  });
});
