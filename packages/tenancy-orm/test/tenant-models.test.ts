import 'mocha';
import { expect } from 'chai';
import assert from 'node:assert/strict';
import { DI } from '@spinajs/di';
import { InvalidArgument, InvalidOperation } from '@spinajs/exceptions';
import { Connection, ModelBase, Orm } from '@spinajs/orm';
import { createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';

import { TENANCY_ORM_DEFAULTS, TENANT_MODEL_DECLARED, Tenant, TenantModels, registerTenantModel } from '../src/index.js';
import { bootApp } from './support/app.js';
import { Carrier, Invoice, InvoiceLine, Ledger, Note, TenantOwned } from './support/models.js';
import { TestTenantModels } from './support/tenant-models.js';

class Special extends Invoice {}

describe('TenantModels', function () {
  this.timeout(30_000);

  let app: TestApp;
  let models: TenantModels;

  before(async () => {
    app = await bootApp();
    models = DI.resolve(TenantModels);
  });

  after(async () => {
    await app.dispose();
  });

  it('resolves a decorated model with the defaults', () => {
    expect(models.of(Invoice)).to.deep.eq({ model: Invoice, table: 'invoice', isolation: 'row', column: 'tenant_id', rls: false });
    expect(models.of(Note)?.column).to.eq('org');
    expect(models.of(Carrier)).to.eq(undefined);
    expect(models.of(undefined)).to.eq(undefined);
  });

  it('finds a model by its table in any letter case, and a subclass by its declaring ancestor', () => {
    expect(models.ofTable('invoice_line')?.model).to.eq(InvoiceLine);
    expect(models.ofTable('INVOICE_LINE')?.model).to.eq(InvoiceLine);
    expect(models.ofTable('carrier')).to.eq(undefined);
    expect(models.of(Special)?.model).to.eq(Invoice);
    expect(models.has(Special)).to.eq(true);
  });

  it('lists the models with a table', () => {
    const tables = models.all().map((entry) => entry.table);
    expect(tables).to.include.members(['invoice', 'invoice_line', 'note']);
    expect(tables).to.not.include('');
    expect(models.Any).to.eq(true);
  });

  it('declares a model the package does not own, once', () => {
    class Plain extends ModelBase<Plain> {}
    registerTenantModel(Plain, { column: 'owner_org', rls: true });
    registerTenantModel(Plain, { rls: true, column: 'owner_org' });
    expect(models.of(Plain)).to.include({ column: 'owner_org', rls: true });
    expect(() => registerTenantModel(Plain, { column: 'other' })).to.throw(InvalidArgument, 'Plain is already registered as a tenant model with other options');
  });

  // No @Model() here: a class it registers joins the Models of every later suite's Orm, without a table.
  it('lets a subclass declare its own options', () => {
    class SpecialDoc extends Invoice {}
    registerTenantModel(SpecialDoc, { column: 'org' });
    expect(models.of(SpecialDoc)).to.include({ model: SpecialDoc, table: 'invoice', column: 'org' });
    expect(models.of(Invoice)?.column).to.eq('tenant_id');
  });

  it('takes the nearest declaring class, also one declared after its subclass was decorated', () => {
    class Base extends ModelBase<Base> {}
    registerTenantModel(Base, { column: 'base_org' });
    class Middle extends Base {}
    // Its descriptor is made here, with a copy of what Base declared.
    @Connection('default')
    class Leaf extends Middle {}
    expect(models.of(Leaf)).to.include({ model: Base, column: 'base_org' });

    registerTenantModel(Middle, { column: 'middle_org' });
    expect(models.of(Leaf)).to.include({ model: Middle, column: 'middle_org' });
    expect(models.of(Base)?.column).to.eq('base_org');
  });

  it('refuses a column that is no identifier', () => {
    class Spaced extends ModelBase<Spaced> {}
    expect(() => registerTenantModel(Spaced, { column: 'a b' })).to.throw(InvalidArgument, 'Spaced: column must be a column name, got "a b"');
  });

  it('refuses a row-mode model without a column, and rls in schema mode, when it is resolved', () => {
    class NoColumn extends ModelBase<NoColumn> {}
    class SchemaRls extends ModelBase<SchemaRls> {}
    registerTenantModel(NoColumn, { column: false });
    registerTenantModel(SchemaRls, { isolation: 'schema', rls: true });
    expect(() => models.of(NoColumn)).to.throw(InvalidArgument, "NoColumn: row isolation needs a tenant column; column: false is for isolation 'schema'");
    expect(() => models.of(SchemaRls)).to.throw(InvalidArgument, "SchemaRls: rls is for isolation 'row'; a schema-mode table holds the rows of one tenant");
    expect(models.isolationOf(SchemaRls)).to.eq('schema');
  });

  it('refuses to declare a model the Orm already registered', () => {
    expect(() => registerTenantModel(Carrier)).to.throw(InvalidOperation, 'registerTenantModel(): the Orm has already registered Carrier; register a tenant model before the application boots');
  });

  it('refuses @Tenant() on a model the Orm already registered, and writes or announces nothing', () => {
    const declared: unknown[] = [];
    const listener = (model: unknown) => declared.push(model);
    DI.on(TENANT_MODEL_DECLARED, listener);
    try {
      expect(() => Tenant({ column: 'org' })(Carrier)).to.throw(InvalidOperation, '@Tenant(): the Orm has already registered Carrier; declare a tenant model before the application boots');
    } finally {
      DI.off(TENANT_MODEL_DECLARED, listener);
    }
    expect(models.has(Carrier)).to.eq(false);
    expect(declared).to.deep.eq([]);
  });

  it('lets @Tenant() repeat the declaration of a registered model, and refuses other options first', () => {
    expect(() => Tenant()(Invoice)).to.not.throw();
    expect(() => Tenant({ column: 'org' })(Invoice)).to.throw(InvalidArgument, 'Invoice is already registered as a tenant model with other options');
    expect(() => registerTenantModel(Invoice)).to.throw(InvalidOperation, 'registerTenantModel(): the Orm has already registered Invoice');
    expect(models.of(Invoice)?.column).to.eq('tenant_id');
  });

  it('is one registered service, whatever connection a query comes from', async () => {
    expect(DI.getRegisteredTypes(TenantModels)).to.include(TenantModels);
    const driver = (await app.resolve(Orm)).Connections.get('default');
    if (!driver) throw new Error('no default connection');
    expect(driver.select().Container.resolve(TenantModels)).to.eq(models);
  });

  it('reads tenancy.orm of the application it runs in', async () => {
    await app.dispose();
    app = await bootApp({ orm: { column: 'org_id', rls: true } });
    models = DI.resolve(TenantModels);
    expect(models.of(Invoice)).to.include({ column: 'org_id', rls: true });
    expect(models.of(Note)?.column).to.eq('org');
  });

  it('is replaced by the test double in every suite', () => {
    expect(models).to.be.instanceOf(TestTenantModels);
  });
});

describe('TenantModels, tables and isolation of the application models', function () {
  this.timeout(30_000);

  class PlacedDoc extends ModelBase<PlacedDoc> {}
  class PlacedWithColumn extends ModelBase<PlacedWithColumn> {}
  class ByDefault extends ModelBase<ByDefault> {}
  class Unrelated extends ModelBase<Unrelated> {}

  let app: TestApp;
  let models: TestTenantModels;

  before(async () => {
    app = await bootApp();
    models = DI.resolve(TestTenantModels);
  });

  after(async () => {
    await app.dispose();
  });

  it('knows the table of a subclass, under a declared model or an abstract @Tenant() base', () => {
    expect(models.ofTable('archived_note')?.entry).to.include({ model: Note, table: 'archived_note', column: 'org' });
    expect(models.ofTable('ledger')?.entry).to.include({ model: TenantOwned, table: 'ledger', column: 'tenant_id' });
    expect(models.of(Ledger)?.table).to.eq('ledger');
    expect(models.of(Special)?.table).to.eq('invoice');
  });

  it('lists one entry per model of the ORM under a tenant model, each with its own table', () => {
    const entries = models.all();
    expect(entries.map((entry) => entry.table)).to.not.include('');
    expect(entries.filter((entry) => entry.model === TenantOwned).map((entry) => entry.table)).to.deep.eq(['ledger']);
    expect(entries.filter((entry) => entry.model === Note).map((entry) => entry.table).sort()).to.deep.eq(['archived_note', 'note']);
    expect(entries.find((entry) => entry.table === 'archived_note')).to.include({ column: 'org', rls: false });
  });

  it('accepts isolation schema: no tenant column, no row level security', () => {
    models.declare(PlacedDoc, { isolation: 'schema' });
    try {
      expect(models.of(PlacedDoc)).to.deep.include({ isolation: 'schema', column: '', rls: false });
      expect(models.isolationOf(PlacedDoc)).to.equal('schema');
    } finally {
      models.forget(PlacedDoc);
    }

    class Decorated extends ModelBase<Decorated> {}
    Tenant({ isolation: 'schema' })(Decorated);
    expect(models.isolationOf(Decorated)).to.equal('schema');
  });

  it('records a column the model names and requires none', () => {
    models.declare(PlacedWithColumn, { isolation: 'schema', column: 'tenant_id' });
    models.declare(PlacedDoc, { isolation: 'schema', column: false });
    try {
      expect(models.of(PlacedWithColumn)?.column).to.equal('tenant_id');
      expect(models.of(PlacedDoc)?.column).to.equal('');
    } finally {
      models.forget(PlacedWithColumn);
      models.forget(PlacedDoc);
    }
  });

  it('keeps row mode as it was', () => {
    models.declare(ByDefault, {});
    try {
      expect(models.of(ByDefault)).to.deep.include({ isolation: 'row', column: 'tenant_id', rls: false });
      expect(models.isolationOf(ByDefault)).to.equal('row');
      expect(models.isolationOf(Unrelated)).to.equal(undefined);
    } finally {
      models.forget(ByDefault);
    }
  });

  it('has defaults for the placement settings', () => {
    expect(TENANCY_ORM_DEFAULTS.maxOpenPlacements).to.equal(200);
    expect(TENANCY_ORM_DEFAULTS.idleCloseMs).to.equal(300000);
    expect(TENANCY_ORM_DEFAULTS.pool).to.deep.equal({ Min: 0, Max: 2, IdleTimeout: 10000 });
  });
});

describe('TenantModels, tenancy.orm', function () {
  this.timeout(30_000);

  let app: TestApp | undefined;

  afterEach(async () => {
    await app?.dispose();
    app = undefined;
  });

  // bootApp() migrates, which resolves the Orm.
  const appWithoutOrm = async (): Promise<TestApp> => {
    const created = await createTestApp({ config: { db: { DefaultConnection: 'sqlite', Connections: [{ Driver: 'orm-driver-sqlite', Filename: ':memory:', Name: 'sqlite' }] } } });
    expect(DI.get(Orm)).to.not.be.ok;
    return created;
  };

  it('lists the models that map a table before the Orm has registered its models', async () => {
    app = await appWithoutOrm();
    const tables = DI.resolve(TestTenantModels)
      .all()
      .map((entry) => entry.table);
    expect(tables).to.include.members(['invoice', 'invoice_line', 'note', 'ledger']);
    expect(tables).to.not.include('');
  });

  it('finds a model by its table before the Orm has registered its models', async () => {
    app = await appWithoutOrm();
    const models = DI.resolve(TestTenantModels);
    expect(models.ofTable('INVOICE_LINE')?.model).to.eq(InvoiceLine);
    expect(models.ofTable('ledger')?.entry).to.include({ model: TenantOwned, table: 'ledger', rls: true });
    expect(models.ofTable('carrier')).to.eq(undefined);
  });

  it('knows whether any model is a tenant model before the Orm has registered its models', async () => {
    app = await appWithoutOrm();
    const models = DI.resolve(TestTenantModels);
    expect(models.Any).to.eq(true);
    models.hideAll(true);
    try {
      expect(models.Any).to.eq(false);
    } finally {
      models.hideAll(false);
    }
  });

  it('lists no rls model while none declares rls and tenancy.orm.rls is off, every one with a table once it is on', async () => {
    const booted = await bootApp();
    app = booted;
    const models = DI.resolve(TestTenantModels);
    models.declare(TenantOwned, {});
    try {
      expect(models.rlsModels()).to.deep.eq([]);
      booted.config.set(['tenancy', 'orm', 'rls'], true);
      expect(models.rlsModels()).to.include.members([Invoice, Ledger, Note]);
    } finally {
      booted.config.set(['tenancy', 'orm', 'rls'], false);
      models.forget(TenantOwned);
    }
  });

  it('lays the options of a model over tenancy.orm', async () => {
    app = await bootApp({ orm: { column: 'org_id', rls: true } });
    const models = DI.resolve(TestTenantModels);
    // The Orm does not list Plain, so TM-D1 still lets it be declared after the boot.
    class Plain extends ModelBase<Plain> {}
    registerTenantModel(Plain);
    expect(models.of(Plain)).to.include({ column: 'org_id', rls: true });
    expect(models.of(Note)).to.include({ column: 'org', rls: true });
  });

  it('refuses a tenancy.orm value of the wrong type when the application boots', async () => {
    await assert.rejects(bootApp({ orm: { rls: 'sometimes' } }), /tenancy\.orm\.rls must be boolean/);
    await assert.rejects(bootApp({ orm: { column: 'not a column' } }), /tenancy\.orm\.column must match pattern/);
    await assert.rejects(bootApp({ orm: { column: true } }), /tenancy\.orm\.column/);
  });

  it("isolation 'schema' is the mode of a model that names none", async () => {
    // Set after the boot: the fixtures' migration would meet TenantOwned's rls: true in schema mode.
    const booted = await bootApp();
    app = booted;
    const models = DI.resolve(TestTenantModels);
    class ByDefault extends ModelBase<ByDefault> {}
    class RowWithColumn extends ModelBase<RowWithColumn> {}
    booted.config.set(['tenancy', 'orm', 'isolation'], 'schema');
    models.declare(ByDefault, {});
    models.declare(RowWithColumn, { isolation: 'row', column: 'tenant_id' });
    try {
      expect(models.of(ByDefault)).to.deep.include({ isolation: 'schema', column: '' });
      expect(models.isolationOf(ByDefault)).to.equal('schema');
      expect(models.of(RowWithColumn)?.isolation).to.equal('row');
      expect(() => models.of(TenantOwned)).to.throw(InvalidArgument, "TenantOwned: rls is for isolation 'row'");
    } finally {
      booted.config.set(['tenancy', 'orm', 'isolation'], 'row');
      models.forget(ByDefault);
      models.forget(RowWithColumn);
    }
  });

  it('accepts the placement settings', async () => {
    const booted = await bootApp({ orm: { maxOpenPlacements: 5, idleCloseMs: 0, pool: { Max: 4 } } });
    app = booted;

    expect(booted.config.get(['tenancy', 'orm', 'maxOpenPlacements'])).to.equal(5);
    expect(booted.config.get(['tenancy', 'orm', 'pool', 'Max'])).to.equal(4);
  });

  it('still validates rlsBypassRole', async () => {
    await assert.rejects(bootApp({ orm: { rlsBypassRole: '' } }));
  });
});
