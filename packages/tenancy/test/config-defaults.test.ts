import 'mocha';
import { expect } from 'chai';
import { DI } from '@spinajs/di';
import type { TestApp } from '@spinajs/testing';

import shipped from '../src/config/tenancy.js';
import { TENANCY_CONFIGURATION_SCHEMA, TenancyConfigBootstrapper } from '../src/index.js';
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

describe('TenancyConfigBootstrapper', () => {
  const schemas = (): object[] => DI.get(Array.ofType<object>('__configurationSchema__')) ?? [];
  let saved: object[] = [];

  beforeEach(() => {
    saved = [...schemas()];
  });

  afterEach(() => {
    DI.uncache('__configurationSchema__');
    for (const other of saved) DI.register(other).asValue('__configurationSchema__');
  });

  it('registers the tenancy schema again after the cache lost the registration made at import', () => {
    DI.uncache('__configurationSchema__');
    expect(schemas()).to.not.include(TENANCY_CONFIGURATION_SCHEMA);
    new TenancyConfigBootstrapper().bootstrap();
    expect(schemas()).to.include(TENANCY_CONFIGURATION_SCHEMA);
  });
});
