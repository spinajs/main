import 'mocha';
import { expect } from 'chai';
import assert from 'node:assert/strict';
import { DI } from '@spinajs/di';
import { InvalidArgument, InvalidOperation } from '@spinajs/exceptions';
import { Connection, Model, ModelBase, Orm, OrmMigrationGuard } from '@spinajs/orm';
import { createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';

import { TENANT_MODEL_DECLARED, Tenant, TenantModels, registerTenantModel } from '../src/index.js';
import type { TenantModelEntry, TenantModelOptions } from '../src/index.js';
import { DECLARED_TENANT_MODELS } from '../src/tenant-models.js';
import { bootApp } from './support/app.js';
import { Carrier, Invoice, InvoiceLine, Ledger, Note, TenantOwned } from './support/models.js';
import { inTenant } from './support/scope.js';
import { TestTenantModels } from './support/tenant-models.js';

class Special extends Invoice {}

const recorded = (): unknown[] => DI.getRegisteredTypes<unknown>(DECLARED_TENANT_MODELS.key) ?? [];

const lateDeclaration = (entry: string, name: string): string => `${entry}: ${name} cannot become a tenant model after the application booted; tenant models are declared before the application boots`;

describe('TenantModels', function () {
  this.timeout(30_000);

  class Plain extends ModelBase<Plain> {}
  class Base extends ModelBase<Base> {}
  class Middle extends Base {}
  class NoColumn extends ModelBase<NoColumn> {}
  class SchemaRls extends ModelBase<SchemaRls> {}
  class Late extends ModelBase<Late> {}

  let app: TestApp;
  let models: TenantModels;
  // Decorated inside the boot, so that the Orm of this application alone lists SpecialDoc.
  let SpecialDoc: typeof Invoice;
  let Leaf: typeof Middle;
  let leafBeforeMiddle: TenantModelEntry | undefined;

  before(async () => {
    app = await bootApp(undefined, (double) => {
      registerTenantModel(Plain, { column: 'owner_org', rls: true });
      @Model('invoice')
      class OwnModel extends Invoice {}
      SpecialDoc = OwnModel;
      registerTenantModel(SpecialDoc, { column: 'org' });
      // Every option is given: no Configuration is resolved yet to fill one in.
      registerTenantModel(Base, { isolation: 'row', column: 'base_org', rls: false });
      // Its descriptor is made here, with a copy of what Base declared.
      @Connection('default')
      class LeafOfMiddle extends Middle {}
      Leaf = LeafOfMiddle;
      leafBeforeMiddle = double.of(Leaf);
      registerTenantModel(Middle, { isolation: 'row', column: 'middle_org', rls: false });
      registerTenantModel(NoColumn, { column: false });
      registerTenantModel(SchemaRls, { isolation: 'schema', rls: true });
    });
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
    registerTenantModel(Plain, { rls: true, column: 'owner_org' });
    expect(models.of(Plain)).to.include({ column: 'owner_org', rls: true });
    expect(() => registerTenantModel(Plain, { column: 'other' })).to.throw(InvalidArgument, 'Plain is already registered as a tenant model with other options');
  });

  it('lets a subclass with its own @Model() declare its own options', () => {
    expect(models.of(SpecialDoc)).to.include({ model: SpecialDoc, table: 'invoice', column: 'org' });
    expect(models.of(Invoice)?.column).to.eq('tenant_id');
  });

  it('takes the nearest declaring class, also one declared after its subclass was decorated', () => {
    expect(leafBeforeMiddle).to.include({ model: Base, column: 'base_org' });
    expect(models.of(Leaf)).to.include({ model: Middle, column: 'middle_org' });
    expect(models.of(Base)?.column).to.eq('base_org');
  });

  it('refuses a column that is no identifier', () => {
    class Spaced extends ModelBase<Spaced> {}
    expect(() => registerTenantModel(Spaced, { column: 'a b' })).to.throw(InvalidArgument, 'Spaced: column must be a column name, got "a b"');
  });

  it('refuses a row-mode model without a column, and rls in schema mode, when it is resolved', () => {
    expect(() => models.of(NoColumn)).to.throw(InvalidArgument, "NoColumn: row isolation needs a tenant column; column: false is for isolation 'schema'");
    expect(() => models.of(SchemaRls)).to.throw(InvalidArgument, "SchemaRls: rls is for isolation 'row'; a schema-mode table holds the rows of one tenant");
    expect(models.isolationOf(SchemaRls)).to.eq('schema');
  });

  it('refuses registerTenantModel() once the Orm resolved, for a model the Orm lists and for one it does not', () => {
    expect(() => registerTenantModel(Carrier)).to.throw(InvalidOperation, lateDeclaration('registerTenantModel()', 'Carrier'));
    expect(() => registerTenantModel(Late, { column: 'org' })).to.throw(InvalidOperation, lateDeclaration('registerTenantModel()', 'Late'));
    expect(models.has(Carrier)).to.eq(false);
    expect(models.has(Late)).to.eq(false);
  });

  it('refuses @Tenant() once the Orm resolved, and writes, records or announces nothing', () => {
    const declared: unknown[] = [];
    const listener = (model: unknown) => declared.push(model);
    DI.on(TENANT_MODEL_DECLARED, listener);
    try {
      expect(() => Tenant({ column: 'org' })(Carrier)).to.throw(InvalidOperation, lateDeclaration('@Tenant()', 'Carrier'));
      expect(() => Tenant()(Late)).to.throw(InvalidOperation, lateDeclaration('@Tenant()', 'Late'));
    } finally {
      DI.off(TENANT_MODEL_DECLARED, listener);
    }
    expect(models.has(Carrier)).to.eq(false);
    expect(models.has(Late)).to.eq(false);
    expect(declared).to.deep.eq([]);
    expect(recorded()).to.not.include(Carrier);
    expect(recorded()).to.not.include(Late);
  });

  it('refuses @Tenant() after the boot on a class that only inherits a declaration, rather than taking it for a repeat', () => {
    expect(() => Tenant({ rls: true })(Ledger)).to.throw(InvalidOperation, lateDeclaration('@Tenant()', 'Ledger'));
  });

  it('lets either entry point repeat the declaration of a model after the boot, and refuses other options first', () => {
    expect(() => Tenant()(Invoice)).to.not.throw();
    expect(() => registerTenantModel(Invoice)).to.not.throw();
    expect(() => Tenant({ column: 'org' })(Invoice)).to.throw(InvalidArgument, 'Invoice is already registered as a tenant model with other options');
    expect(() => registerTenantModel(Invoice, { column: 'org' })).to.throw(InvalidArgument, 'Invoice is already registered as a tenant model with other options');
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

describe('TenantModels, a declared class the Orm does not list', function () {
  this.timeout(30_000);

  // No @Model() of their own: the Orm runs their statements as Carrier, which is no tenant model.
  class TenantCarrier extends Carrier {}
  class DecoratedCarrier extends Carrier {}
  class ReturningCarrier extends Carrier {}

  const unlisted = (name: string): string =>
    `${name} is declared a tenant model, but the Orm does not list it, so its statements run as Carrier, the listed model it extends; give ${name} its own @Model(), or declare Carrier a tenant model before the application boots`;

  let app: TestApp | undefined;

  afterEach(async () => {
    await app?.dispose();
    app = undefined;
  });

  // Not bootApp(): its migration runs statements, and the gate refuses every one. The Orm boots without the migration guard.
  const bootDeclaring = async (declare: () => void): Promise<void> => {
    app = await createTestApp({
      config: { db: { DefaultConnection: 'sqlite', Connections: [{ Driver: 'orm-driver-sqlite', Filename: ':memory:', Name: 'sqlite' }], StrictTableCheck: false } },
      register: declare,
    });
    await app.container.resolve(OrmMigrationGuard, [{ Enabled: false }]);
    await app.resolve(Orm);
  };

  it('makes Any, ofTable(), all() and rlsModels() throw, naming the class and the fix', async () => {
    await bootDeclaring(() => registerTenantModel(TenantCarrier));
    const models = DI.resolve(TenantModels);
    expect(models.has(TenantCarrier)).to.eq(true);
    expect(() => models.Any).to.throw(InvalidOperation, unlisted('TenantCarrier'));
    expect(() => models.ofTable('carrier')).to.throw(InvalidOperation, unlisted('TenantCarrier'));
    expect(() => models.all()).to.throw(InvalidOperation, unlisted('TenantCarrier'));
    expect(() => models.rlsModels()).to.throw(InvalidOperation, unlisted('TenantCarrier'));
  });

  it('refuses entering a tenant scope and a statement on the listed model it extends, through @Tenant() too', async () => {
    await bootDeclaring(() => Tenant()(DecoratedCarrier));
    const refused = (err: unknown) => err instanceof InvalidOperation && err.message === unlisted('DecoratedCarrier');
    await assert.rejects(inTenant('t1', () => Carrier.all()), refused);
    // Outside any scope no scope guard runs: the placement middleware refuses the builder when it is created.
    await assert.rejects(async () => {
      await Carrier.all();
    }, refused);
  });

  it('refuses a class declared after the index was built, in an application of a child container', async () => {
    const child = await createTestApp({
      scope: 'child',
      config: { db: { DefaultConnection: 'sqlite', Connections: [{ Driver: 'orm-driver-sqlite', Filename: ':memory:', Name: 'sqlite' }], StrictTableCheck: false } },
    });
    let Late: typeof ModelBase | undefined;
    try {
      await child.container.resolve(OrmMigrationGuard, [{ Enabled: false }]);
      await child.resolve(Orm);
      expect(DI.get(Orm)).to.not.be.ok;
      const models = child.container.resolve(TenantModels);
      expect(models.ofTable('late_doc')).to.eq(undefined);

      @Connection('default')
      @Model('late_doc')
      @Tenant()
      class LateDoc extends ModelBase<LateDoc> {}
      Late = LateDoc;

      const refusal = 'LateDoc is declared a tenant model, but the Orm does not list it; give LateDoc its own @Model()';
      expect(() => models.Any).to.throw(InvalidOperation, refusal);
      expect(() => models.ofTable('late_doc')).to.throw(InvalidOperation, refusal);
    } finally {
      // A child application leaves the root's registrations as they are.
      if (Late !== undefined) DI.unregister(Late);
      await child.dispose();
    }
    expect(recorded()).to.not.include(Late);
  });

  it('records a declaration repeated in a later application, which a disposed one dropped', async () => {
    await bootDeclaring(() => registerTenantModel(ReturningCarrier));
    await app?.dispose();
    app = undefined;
    expect(recorded()).to.not.include(ReturningCarrier);

    await bootDeclaring(() => registerTenantModel(ReturningCarrier));
    expect(() => DI.resolve(TenantModels).Any).to.throw(InvalidOperation, unlisted('ReturningCarrier'));
  });

  it('refuses a second tenant model of one name on another table, before anything is written', async () => {
    let First: typeof ModelBase | undefined;
    let Second: typeof Carrier | undefined;
    let refusal: unknown;
    await bootDeclaring(() => {
      {
        @Connection('default')
        @Model('twin')
        @Tenant()
        class Twin extends ModelBase<Twin> {}
        First = Twin;
      }
      {
        class Twin extends Carrier {}
        Second = Twin;
        try {
          registerTenantModel(Twin);
        } catch (err) {
          refusal = err;
        }
      }
    });
    const models = DI.resolve(TenantModels);
    expect(refusal)
      .to.be.instanceOf(InvalidOperation)
      .with.property(
        'message',
        'Twin cannot become a tenant model on table carrier: another tenant model named Twin is declared on table twin, and two tenant models of one name cannot be told apart; rename one of them. If Twin has its own @Model(), put @Tenant() above it, so that table is the one compared',
      );
    expect(models.has(Second)).to.eq(false);
    expect(recorded()).to.include(First).and.not.include(Second);
    expect(models.Any).to.eq(true);
  });

  it('accepts a second tenant model of one name on the same table, as one module loaded twice', async () => {
    let First: typeof ModelBase | undefined;
    let Second: typeof ModelBase | undefined;
    await bootDeclaring(() => {
      {
        @Connection('default')
        @Model('copy')
        @Tenant()
        class Copy extends ModelBase<Copy> {}
        First = Copy;
      }
      {
        @Connection('default')
        @Model('copy')
        class Copy extends ModelBase<Copy> {}
        Second = Copy;
        registerTenantModel(Copy);
      }
    });
    const models = DI.resolve(TenantModels);
    expect(models.has(Second)).to.eq(true);
    expect(recorded()).to.include(First);
    expect(models.Any).to.eq(true);
  });

  it('lets a declared class that maps no table through', async () => {
    class Loose extends ModelBase<Loose> {}
    app = await bootApp(undefined, () => registerTenantModel(Loose));
    const models = DI.resolve(TenantModels);
    expect(recorded()).to.include.members([TenantOwned, Loose]);
    expect(models.Any).to.eq(true);
    expect(models.all().map((entry) => entry.table)).to.include('ledger');

    await app.dispose();
    app = undefined;
    expect(recorded()).to.not.include(Loose);
  });
});

describe('TenantModels, tables and isolation of the application models', function () {
  this.timeout(30_000);

  class PlacedDoc extends ModelBase<PlacedDoc> {}
  class PlacedWithColumn extends ModelBase<PlacedWithColumn> {}
  class ByDefault extends ModelBase<ByDefault> {}
  class Unrelated extends ModelBase<Unrelated> {}
  class Decorated extends ModelBase<Decorated> {}
  class Typo extends ModelBase<Typo> {}
  class Overridden extends ModelBase<Overridden> {}
  class OwnOptions extends Overridden {}

  let app: TestApp;
  let models: TestTenantModels;

  before(async () => {
    app = await bootApp(undefined, () => {
      Tenant({ isolation: 'schema' })(Decorated);
      // Options read from JSON reach the decorator untyped.
      registerTenantModel(Typo, JSON.parse('{ "isolation": "rows", "rls": true }') as TenantModelOptions);
      registerTenantModel(OwnOptions, { column: 'own_org' });
    });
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

  it('reads an isolation that is neither row nor schema as row mode', () => {
    expect(models.of(Typo)).to.include({ isolation: 'row', column: 'tenant_id', rls: true });
    expect(models.isolationOf(Typo)).to.equal('row');
  });

  it("lets a class's own declaration win over the double's override of its base, and the double's override of the class over both", () => {
    models.declare(Overridden, { column: 'base_override' });
    try {
      expect(models.of(OwnOptions)).to.include({ model: OwnOptions, column: 'own_org' });
      expect(models.of(Overridden)?.column).to.equal('base_override');
      models.declare(OwnOptions, { column: 'leaf_override' });
      expect(models.of(OwnOptions)?.column).to.equal('leaf_override');
    } finally {
      models.forget(Overridden);
      models.forget(OwnOptions);
    }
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
    class Plain extends ModelBase<Plain> {}
    app = await bootApp({ orm: { column: 'org_id', rls: true } }, () => registerTenantModel(Plain));
    const models = DI.resolve(TestTenantModels);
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
