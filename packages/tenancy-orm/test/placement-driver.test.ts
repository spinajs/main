import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { DI } from '@spinajs/di';
import { InvalidOperation, NotSupported } from '@spinajs/exceptions';
import { ormConnection } from '@spinajs/orm';
import type { TestApp } from '@spinajs/testing';
import { TenantUnavailable } from '@spinajs/tenancy';

import { TenantPlacementDriver, registerTenantModel, unregisterTenantModel } from '../src/index.js';
import { tenantPool } from '../src/placements.js';
import { ContractDoc, ContractNote, FakeCatalog, FakePlacement, LaterPlacement, bootContractApp } from './support/placement-contract.js';
import { inTenant } from './support/scope.js';
import { seedTenant } from './support/tenants.js';

const expect = chai.expect;
chai.use(chaiAsPromised);

function registered<T extends TenantPlacementDriver>(type: new () => T): T {
  const resolved: unknown = DI.resolve(Array.ofType(TenantPlacementDriver));
  const all: unknown[] = Array.isArray(resolved) ? resolved : [];
  const found = all.find((driver): driver is T => driver instanceof type && driver.constructor === type);
  if (!found) throw new Error(`${type.name} is not registered`);
  return found;
}

describe('TenantPlacementDriver', function () {
  this.timeout(60_000);

  describe('with an engine that places the connection', () => {
    let app: TestApp;
    const catalog = new FakeCatalog();

    before(async () => {
      registerTenantModel(ContractDoc, { isolation: 'schema', column: false });
      app = await bootContractApp([FakePlacement, LaterPlacement]);
      catalog.install(ormConnection('pc'));
      await seedTenant({ id: 'acme', placement: { kind: 'schema', schema: 't_acme' } });
      await seedTenant({ id: 'globex', placement: { kind: 'schema', schema: 't_globex' } });
      await seedTenant({ id: 'bare' });
      await seedTenant({ id: 'flat', placement: { kind: 'schema', schema: 'main' } });
      await seedTenant({ id: 'lost', placement: { kind: 'schema', schema: 't_lost' } });
    });

    after(async () => {
      await app?.dispose();
      unregisterTenantModel(ContractDoc);
    });

    it('asks the last registered driver that supports the connection for the options of the tenant connection', async () => {
      const options = await inTenant('acme', () => Promise.resolve(ormConnection('pc').Options));

      expect(options.Name).to.equal('pc@acme');
      expect(options.Options).to.deep.equal({ Fake: 'later', Schemas: ['main'] });
    });

    it('leaves a connection that holds no schema-mode model alone', async () => {
      const options = await inTenant('acme', () => Promise.resolve(ormConnection('default').Options));

      expect(options.Name).to.equal('sqlite');
    });

    it('passes on what the driver refuses about the base connection', async () => {
      const later = registered(LaterPlacement);
      later.refusal = new NotSupported('fake: no second connection');
      try {
        await expect(inTenant('globex', () => Promise.resolve(ormConnection('pc')))).to.be.rejectedWith(NotSupported, 'fake: no second connection');
      } finally {
        later.refusal = undefined;
      }
    });

    it('fails closed for a tenant the registry does not know, and for one without a placement', async () => {
      await expect(inTenant('ghost', () => ContractNote.where('Id', 1).first())).to.be.rejectedWith(TenantUnavailable, 'no tenant "ghost"');
      await expect(inTenant('bare', () => ContractNote.where('Id', 1).first())).to.be.rejectedWith(InvalidOperation, 'tenant "bare" has no placement');
    });

    it('fails closed for a tenant whose schema is one the driver lists as shared', async () => {
      await expect(inTenant('flat', () => ContractNote.where('Id', 1).first())).to.be.rejectedWith(InvalidOperation, 'the schema "main" of tenant "flat" is a shared schema of connection pc');
    });

    it('fails closed for a tenant whose schema the base connection does not find', async () => {
      await expect(inTenant('lost', () => ContractNote.where('Id', 1).first())).to.be.rejectedWith(InvalidOperation, 'the schema "t_lost" of tenant "lost" does not exist');
    });

    it('fails closed for a tenant whose schema lacks a schema-mode table, by the tables the base connection lists', async () => {
      const tables = catalog.tables;
      catalog.tables = new Set<string>();
      try {
        await expect(inTenant('acme', () => ContractNote.where('Id', 1).first())).to.be.rejectedWith(InvalidOperation, 'pc_docs of schema-mode model ContractDoc is missing in schema t_acme');
      } finally {
        catalog.tables = tables;
      }
    });
  });

  describe('with no engine for the connection', () => {
    let app: TestApp;

    before(async () => {
      registerTenantModel(ContractDoc, { isolation: 'schema', column: false });
      app = await bootContractApp([]);
      await seedTenant({ id: 'acme', placement: { kind: 'schema', schema: 't_acme' } });
    });

    after(async () => {
      await app?.dispose();
      unregisterTenantModel(ContractDoc);
    });

    it('has no placement driver of its own', () => {
      const all: unknown = DI.resolve(Array.ofType(TenantPlacementDriver));

      expect(all).to.deep.equal([]);
    });

    it('refuses the lookup inside a tenant (TEN006)', async () => {
      const lookup = inTenant('acme', () => Promise.resolve(ormConnection('pc')));

      await expect(lookup).to.be.rejectedWith(NotSupported, 'no placement driver supports connection pc, which uses orm-driver-sqlite');
      await expect(inTenant('acme', () => Promise.resolve(ormConnection('pc')))).to.be.rejectedWith(NotSupported, 'TEN006');
    });

    it('leaves the lookup alone outside a tenant', () => {
      expect(ormConnection('pc').Options.Name).to.equal('pc');
    });
  });

  it('lays tenancy.orm.pool over the pool of the base connection (SM-10, SM-12)', () => {
    expect(tenantPool({ Min: 3, Max: 20, AcquireTimeout: 5000 }, undefined)).to.deep.equal({ Min: 0, Max: 2, IdleTimeout: 10000, AcquireTimeout: 5000 });
    expect(tenantPool(undefined, { Max: 4, IdleTimeout: 0 })).to.deep.equal({ Min: 0, Max: 4, IdleTimeout: 0, AcquireTimeout: undefined });
  });
});
