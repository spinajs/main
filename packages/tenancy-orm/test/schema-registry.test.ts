import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { InvalidArgument } from '@spinajs/exceptions';
import { ModelBase } from '@spinajs/orm';
import type { TestApp } from '@spinajs/testing';

import { TENANCY_ORM_DEFAULTS, Tenant, isolationOfModel, registerTenantModel, tenantModelOf } from '../src/index.js';
import { registryVersion, unregisterTenantModel, withoutTenantModels } from '../src/registry.js';
import { bootApp } from './support/app.js';
import { TenantOwned } from './support/models.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

class PlacedDoc extends ModelBase<PlacedDoc> {}
class PlacedWithColumn extends ModelBase<PlacedWithColumn> {}
class PlacedRls extends ModelBase<PlacedRls> {}
class ByDefault extends ModelBase<ByDefault> {}
class Unrelated extends ModelBase<Unrelated> {}

describe('schema-mode tenant models in the registry', () => {
  afterEach(() => {
    for (const model of [PlacedDoc, PlacedWithColumn, PlacedRls, ByDefault]) unregisterTenantModel(model);
  });

  it('accepts isolation schema: no tenant column, no row level security', () => {
    registerTenantModel(PlacedDoc, { isolation: 'schema' });

    expect(tenantModelOf(PlacedDoc)).to.deep.include({ isolation: 'schema', column: '', rls: false });
    expect(isolationOfModel(PlacedDoc)).to.equal('schema');

    Tenant({ isolation: 'schema' })(PlacedWithColumn);
    expect(isolationOfModel(PlacedWithColumn)).to.equal('schema');
  });

  it('records a column the model names and requires none', () => {
    registerTenantModel(PlacedWithColumn, { isolation: 'schema', column: 'tenant_id' });
    registerTenantModel(PlacedDoc, { isolation: 'schema', column: false });

    expect(tenantModelOf(PlacedWithColumn)?.column).to.equal('tenant_id');
    expect(tenantModelOf(PlacedDoc)?.column).to.equal('');
  });

  it('refuses row level security on a schema-mode model when the model is used', () => {
    registerTenantModel(PlacedRls, { isolation: 'schema', rls: true });

    expect(() => tenantModelOf(PlacedRls)).to.throw(InvalidArgument, "PlacedRls: rls is for isolation 'row'");
    expect(isolationOfModel(PlacedRls)).to.equal('schema');
  });

  it('keeps row mode as it was', () => {
    registerTenantModel(ByDefault);

    expect(tenantModelOf(ByDefault)).to.deep.include({ isolation: 'row', column: 'tenant_id', rls: false });
    expect(isolationOfModel(ByDefault)).to.equal('row');
    expect(isolationOfModel(Unrelated)).to.equal(undefined);
  });

  it('counts every change of the registry', () => {
    const before = registryVersion();
    registerTenantModel(PlacedDoc, { isolation: 'schema' });
    unregisterTenantModel(PlacedDoc);

    expect(registryVersion()).to.equal(before + 2);
  });

  it('counts clearing the registry and restoring it', () => {
    const before = registryVersion();
    const restore = withoutTenantModels();
    expect(registryVersion()).to.equal(before + 1);

    restore();
    expect(registryVersion()).to.equal(before + 2);
  });

  it('has defaults for the placement settings', () => {
    expect(TENANCY_ORM_DEFAULTS.maxOpenPlacements).to.equal(200);
    expect(TENANCY_ORM_DEFAULTS.idleCloseMs).to.equal(300000);
    expect(TENANCY_ORM_DEFAULTS.pool).to.deep.equal({ Min: 0, Max: 2, IdleTimeout: 10000 });
  });

  describe('tenancy.orm', () => {
    let app: TestApp | undefined;

    afterEach(async () => {
      await app?.dispose();
      app = undefined;
    });

    it("isolation 'schema' is the mode of a model that names none", async () => {
      // Set after the boot: the fixtures' migration would meet TenantOwned's rls: true in schema mode.
      app = await bootApp();
      app.config.set(['tenancy', 'orm', 'isolation'], 'schema');
      try {
        registerTenantModel(ByDefault);
        registerTenantModel(PlacedWithColumn, { isolation: 'row', column: 'tenant_id' });

        expect(tenantModelOf(ByDefault)).to.deep.include({ isolation: 'schema', column: '' });
        expect(isolationOfModel(ByDefault)).to.equal('schema');
        expect(tenantModelOf(PlacedWithColumn)?.isolation).to.equal('row');
        expect(() => tenantModelOf(TenantOwned)).to.throw(InvalidArgument, "TenantOwned: rls is for isolation 'row'");
      } finally {
        app.config.set(['tenancy', 'orm', 'isolation'], 'row');
      }
    });

    it('accepts the placement settings', async () => {
      app = await bootApp({ orm: { maxOpenPlacements: 5, idleCloseMs: 0, pool: { Max: 4 } } });

      expect(app.config.get(['tenancy', 'orm', 'maxOpenPlacements'])).to.equal(5);
      expect(app.config.get(['tenancy', 'orm', 'pool', 'Max'])).to.equal(4);
    });

    it('still validates rlsBypassRole', async () => {
      await expect(bootApp({ orm: { rlsBypassRole: '' } })).to.be.rejected;
    });
  });
});
