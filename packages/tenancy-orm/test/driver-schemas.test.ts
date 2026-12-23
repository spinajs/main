import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { InvalidArgument, InvalidOperation, NotSupported } from '@spinajs/exceptions';
import { Container, Inject, NewInstance } from '@spinajs/di';
import { SchemaQueryBuilder, ormConnection } from '@spinajs/orm';
import type { TestApp } from '@spinajs/testing';
import { TenantUnavailable } from '@spinajs/tenancy';

import { SchemaTenantProvisioner, refreshPlacedColumns } from '../src/index.js';
import { checkTenantSchema } from '../src/lifecycle/schema-checks.js';
import { tenantPool } from '../src/placements.js';
import { ContractDoc, ContractNote, FakeCatalog, FakeSchemas, bootContractApp } from './support/placement-contract.js';
import { inTenant } from './support/scope.js';
import type { TestTenantModels } from './support/tenant-models.js';
import { seedTenant } from './support/tenants.js';

const expect = chai.expect;
chai.use(chaiAsPromised);

const T1 = '0123456789abcdef0123456789abcdef';

const placeContractDoc = (models: TestTenantModels): void => models.declare(ContractDoc, { isolation: 'schema', column: false });

describe('schema mode asks the driver of the connection', function () {
  this.timeout(60_000);

  describe('with a driver that serves schema isolation', () => {
    let app: TestApp;
    const catalog = new FakeCatalog();
    const schemas = new FakeSchemas();

    before(async () => {
      app = await bootContractApp(placeContractDoc);
      catalog.install(ormConnection('pc'));
      schemas.install(ormConnection('pc'));
      await seedTenant({ id: 'acme', placement: { kind: 'schema', schema: 't_acme' } });
      await seedTenant({ id: 'globex', placement: { kind: 'schema', schema: 't_globex' } });
      await seedTenant({ id: 'initech', placement: { kind: 'schema', schema: 't_initech' } });
      await seedTenant({ id: 'umbrella', placement: { kind: 'schema', schema: 't_umbrella' } });
      await seedTenant({ id: 'bare' });
      await seedTenant({ id: 'flat', placement: { kind: 'schema', schema: 'main' } });
      await seedTenant({ id: 'lost', placement: { kind: 'schema', schema: 't_lost' } });
    });

    after(async () => {
      await app?.dispose();
    });

    it('asks the driver for the options of the tenant connection', async () => {
      const options = await inTenant('acme', () => Promise.resolve(ormConnection('pc').Options));

      expect(options.Name).to.equal('pc@acme');
      expect(options.Options).to.deep.equal({ Fake: 'fake', Schemas: ['main'] });
    });

    it('leaves a connection that holds no schema-mode model alone', async () => {
      const options = await inTenant('acme', () => Promise.resolve(ormConnection('default').Options));

      expect(options.Name).to.equal('sqlite');
    });

    it('passes on what the driver refuses about the base connection', async () => {
      schemas.refusal = new NotSupported('fake: no second connection');
      try {
        await expect(inTenant('globex', () => Promise.resolve(ormConnection('pc')))).to.be.rejectedWith(NotSupported, 'fake: no second connection');
      } finally {
        schemas.refusal = undefined;
      }
    });

    it('refuses a connection whose driver lists its schemas but builds no options for them, at the lookup and at a column read (TEN006)', async () => {
      schemas.optionsRefusal = new NotSupported('fake: an instance of its own');
      try {
        await expect(inTenant('initech', () => Promise.resolve(ormConnection('pc')))).to.be.rejectedWith(
          NotSupported,
          'tenancy-orm: connection pc, which uses orm-driver-sqlite, cannot serve schema isolation: fake: an instance of its own (TEN006)',
        );
        await expect(refreshPlacedColumns('t_acme')).to.be.rejectedWith(NotSupported, 'cannot serve schema isolation: fake: an instance of its own (TEN006)');
      } finally {
        schemas.optionsRefusal = undefined;
      }
    });

    it('refuses to create, read the mark of or drop a tenant schema when the driver has no schema operations (TEN006)', async () => {
      const provisioner = new SchemaTenantProvisioner();
      const refusal = 'tenancy-orm: connection pc, which uses orm-driver-sqlite, cannot serve schema isolation: driver SqliteOrmDriver cannot create, comment or drop schemas (TEN006)';
      catalog.marked = false;
      try {
        await expect(provisioner.owner(ormConnection('pc'), 't_acme')).to.be.rejectedWith(NotSupported, refusal);
        await expect(provisioner.create(ormConnection('pc'), 't_acme', 'acme', T1)).to.be.rejectedWith(NotSupported, refusal);
        await expect(provisioner.drop(ormConnection('pc'), 't_acme', 'acme', T1)).to.be.rejectedWith(NotSupported, refusal);
        expect(() => checkTenantSchema('t_acme', [ormConnection('pc')])).to.throw(NotSupported, refusal);
        expect(() => checkTenantSchema('t_acme', [])).to.throw(InvalidArgument, 'no schema-mode connection can judge the schema name "t_acme"');
      } finally {
        catalog.marked = true;
      }
    });

    it('refuses a name that one of several schema-mode connections refuses, and names that connection', () => {
      // The sqlite connection as a second schema-mode base: it lists a shared schema and refuses one name.
      const second = ormConnection('sqlite');
      const schemas = second.schemas.bind(second);
      const optionsForSchemas = second.optionsForSchemas.bind(second);
      second.schemas = () => ['main'];
      second.optionsForSchemas = () => second.Options;
      // Stays registered on the second base for the rest of the file and answers as the base class once refusing is off.
      let refusing = true;
      @NewInstance()
      @Inject(Container)
      class RefusingSchema extends SchemaQueryBuilder {
        public schemaNameRefusal(schema: string): string | undefined {
          if (!refusing) return super.schemaNameRefusal(schema);
          return schema === 't_mixed' ? 'refused by the second base' : undefined;
        }
      }
      second.Container.register(RefusingSchema).as(SchemaQueryBuilder);
      try {
        checkTenantSchema('t_other', [ormConnection('pc'), second]);
        expect(() => checkTenantSchema('t_mixed', [ormConnection('pc'), second])).to.throw(InvalidArgument, 'on connection sqlite (refused by the second base)');
      } finally {
        second.schemas = schemas;
        second.optionsForSchemas = optionsForSchemas;
        refusing = false;
      }
    });

    it('passes an error of another class from the driver on unchanged', async () => {
      const failure = new InvalidOperation('fake: catalog unreadable');
      schemas.refusal = failure;
      try {
        await expect(inTenant('umbrella', () => Promise.resolve(ormConnection('pc')))).to.be.rejectedWith(failure);
      } finally {
        schemas.refusal = undefined;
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

  describe('with a driver that does not serve schema isolation', () => {
    let app: TestApp;

    before(async () => {
      app = await bootContractApp(placeContractDoc);
      await seedTenant({ id: 'acme', placement: { kind: 'schema', schema: 't_acme' } });
    });

    after(async () => {
      await app?.dispose();
    });

    it('refuses the lookup inside a tenant, naming the connection, the driver and what the driver said (TEN006)', async () => {
      const lookup = inTenant('acme', () => Promise.resolve(ormConnection('pc')));

      await expect(lookup).to.be.rejectedWith(
        NotSupported,
        'tenancy-orm: connection pc, which uses orm-driver-sqlite, cannot serve schema isolation: driver SqliteOrmDriver cannot list the schemas it reads (TEN006)',
      );
      await expect(inTenant('acme', () => Promise.resolve(ormConnection('pc')))).to.be.rejectedWith(NotSupported, 'TEN006');
    });

    it('refuses to read the mark of a tenant schema the same way (TEN006)', async () => {
      await expect(new SchemaTenantProvisioner().owner(ormConnection('pc'), 't_acme')).to.be.rejectedWith(
        NotSupported,
        'tenancy-orm: connection pc, which uses orm-driver-sqlite, cannot serve schema isolation: driver SqliteOrmDriver cannot list the schemas it reads (TEN006)',
      );
    });

    it('refuses a read of the schema-mode columns the same way (TEN006)', async () => {
      await expect(refreshPlacedColumns('t_acme')).to.be.rejectedWith(NotSupported, 'connection pc, which uses orm-driver-sqlite, cannot serve schema isolation');
    });

    it('leaves the lookup alone outside a tenant', () => {
      expect(ormConnection('pc').Options.Name).to.equal('pc');
    });
  });

  it('lays tenancy.orm.pool over the pool of the base connection (SM-10, SM-12)', () => {
    expect(tenantPool({ Min: 3, Max: 20, AcquireTimeout: 5000 }, { Min: 0, Max: 2, IdleTimeout: 10000 })).to.deep.equal({ Min: 0, Max: 2, IdleTimeout: 10000, AcquireTimeout: 5000 });
    expect(tenantPool({ AcquireTimeout: 5000 }, { Min: 0, Max: 4, IdleTimeout: 0, AcquireTimeout: 100 })).to.deep.equal({ Min: 0, Max: 4, IdleTimeout: 0, AcquireTimeout: 100 });
    expect(tenantPool(undefined, { Min: 0, Max: 4, IdleTimeout: 0 })).to.deep.equal({ Min: 0, Max: 4, IdleTimeout: 0, AcquireTimeout: undefined });
  });
});
