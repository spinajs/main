import 'mocha';
import { expect } from 'chai';
import type { TestApp } from '@spinajs/testing';

import '../src/index.js';
import { tenancyApp } from './support/app.js';

const HTTP_DEFAULTS = {
  resolvers: ['domain', 'subdomain', 'path', 'header', 'principal', 'session'],
  header: 'x-tenant',
  unknownTenant: 404,
  optionalControllers: [],
  baseDomains: [],
  pathParam: 'tenant',
  principalAttribute: 'tenant',
  sessionKey: 'tenant',
};

describe('tenancy configuration defaults', () => {
  let app: TestApp | undefined;

  afterEach(async () => {
    await app?.dispose();
    app = undefined;
  });

  it('come from the schema, which leaves tenancy.access unset', async () => {
    app = await tenancyApp();
    expect(app.config.get('tenancy')).to.deep.eq({
      registry: 'ConfigTenantRegistry',
      registryCacheMs: 5000,
      config: { overridable: [] },
      tenants: [],
      http: HTTP_DEFAULTS,
    });
  });

  it('fill the http keys of a tenancy section that sets other keys', async () => {
    app = await tenancyApp({ registryCacheMs: 0 });
    expect(app.config.get('tenancy.http')).to.deep.eq(HTTP_DEFAULTS);
    expect(app.config.get('tenancy.registry')).to.eq('ConfigTenantRegistry');
  });
});
