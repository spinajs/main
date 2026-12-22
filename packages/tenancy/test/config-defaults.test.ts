import 'mocha';
import { expect } from 'chai';
import type { TestApp } from '@spinajs/testing';

import shipped from '../src/config/tenancy.js';
import '../src/index.js';
import { tenancyApp } from './support/app.js';

describe('tenancy shipped config', () => {
  let app: TestApp | undefined;

  afterEach(async () => {
    await app?.dispose();
    app = undefined;
  });

  it('ships the defaults the schema fills into an unset tenancy section', async () => {
    app = await tenancyApp();
    expect(app.config.get('tenancy')).to.deep.eq(shipped.tenancy);
  });

  it('leaves tenancy.access unset, so the access check is picked from those registered', () => {
    expect(shipped.tenancy).to.not.have.property('access');
  });

  it('fills the http defaults of a tenancy section that sets other keys', async () => {
    app = await tenancyApp({ registryCacheMs: 0 });
    expect(app.config.get('tenancy.http')).to.deep.eq(shipped.tenancy.http);
    expect(app.config.get('tenancy.registry')).to.eq('ConfigTenantRegistry');
  });
});
