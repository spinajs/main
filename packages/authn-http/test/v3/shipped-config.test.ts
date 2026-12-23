import 'mocha';
import { expect } from 'chai';
import { configurationViolations, createTestApp, disposeTestApps } from '@spinajs/testing';

import shipped from '../../src/config/authn-http.js';
import { AUTHN_HTTP_CONFIGURATION_SCHEMA } from '../../src/schema.js';

const SCHEMAS = [AUTHN_HTTP_CONFIGURATION_SCHEMA];

describe('authn-http shipped config', () => {
  afterEach(disposeTestApps);

  it('ships no rbac keys and no lockout setting (H31: backoff in the authn throttle, never a lock)', () => {
    expect(shipped).to.not.have.property('rbac');
    expect(JSON.stringify(shipped)).to.not.match(/blockAfterAttempts|lockoutTime/);
  });

  it('scans its cli dir, so authn:check-config is on in every app', () => {
    const dirs = (shipped.system.dirs as { cli?: string[] }).cli ?? [];
    expect(dirs.map((d) => d.replace(/\\/g, '/'))).to.satisfy((list: string[]) => list.some((d) => /\/@spinajs\/authn-http\/lib\/cli$/.test(d)));
  });

  it('keeps the shipped authn.http values equal to the schema defaults', async () => {
    const { config: configuration } = await createTestApp({ scope: 'child', bootstrap: false, schemas: SCHEMAS, config: {} });
    const defaults = configuration.get<Record<string, unknown>>('authn.http');
    for (const [key, value] of Object.entries(shipped.authn.http)) expect(defaults[key], key).to.deep.eq(value);
    expect(await configurationViolations({ schemas: SCHEMAS, config: { authn: shipped.authn } })).to.deep.eq([]);
  });

  it('defaults every authn.http section the code reads', async () => {
    const { config: configuration } = await createTestApp({ scope: 'child', bootstrap: false, schemas: SCHEMAS, config: {} });
    expect(configuration.get('authn.http.hooks.request')).to.eq(false);
    expect(configuration.get('authn.http.registration.notifyExisting')).to.eq(true);
    expect(configuration.get('authn.http.admin.basePath')).to.eq('authn/admin/users');
    expect(configuration.get('authn.http.logout.clearSiteData')).to.deep.eq(['cache', 'cookies', 'storage']);
    expect(configuration.get('authn.http.csrf')).to.deep.eq({ enabled: true, allowedOrigins: [] });
  });
});
