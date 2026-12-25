import '@spinajs/log';
import '@spinajs/orm-sqlite';
import 'mocha';
import * as chai from 'chai';
import { DateTime as Instant } from 'luxon';
import { audit } from '@spinajs/audit';
import { DI } from '@spinajs/di';
import { Connection, DateTime, Model, ModelBase, Orm, Primary, Uuid, ValueConverter, extractModelDescriptor, findColumn } from '@spinajs/orm';
import type { OrmDriver } from '@spinajs/orm';
import { migrateTestDatabase } from '@spinajs/orm/testing';
import { createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';

import { Auditable, AuditReads, AuditTrailTableMigration } from '../../src/index.js';
import type { AuditableModel, AuditableRow } from '../../src/index.js';

const expect = chai.expect;

// Differ in their last byte only.
const U1 = '0b9a4d2e-1c3f-4a5b-8c7d-9e0f1a2b3c4d';
const U2 = '0b9a4d2e-1c3f-4a5b-8c7d-9e0f1a2b3c4e';
const TRAIL = 'ru_reads';

@Connection('sqlite')
@Model('ru_badge')
@Auditable()
@AuditReads({ trail: TRAIL })
class RuBadge extends ModelBase<RuBadge> {
  declare static audit: AuditableModel['audit'];
  declare audit: AuditableRow['audit'];

  @Primary()
  @Uuid()
  public Id: string;

  public Holder: string;
}

@Connection('sqlite')
@Model('ru_counter')
@AuditReads({ trail: TRAIL })
class RuCounter extends ModelBase<RuCounter> {
  @Primary()
  public Id: number;

  public Holder: string;
}

@Connection('sqlite')
@Model('ru_named')
@AuditReads({ trail: TRAIL })
class RuNamed extends ModelBase<RuNamed> {
  @Primary()
  public Id: string;

  public Holder: string;
}

// A date key: its converter's model value (a luxon DateTime) has no subject text.
@Connection('sqlite')
@Model('ru_dated')
@AuditReads({ trail: TRAIL })
class RuDated extends ModelBase<RuDated> {
  @Primary()
  @DateTime()
  public Id: Instant;

  public Holder: string;
}

@Connection('sqlite')
@Model('ru_pair')
@AuditReads({ trail: TRAIL })
class RuPair extends ModelBase<RuPair> {
  @Primary()
  @Uuid()
  public A: string;

  @Primary()
  public B: number;

  public Holder: string;
}

// Its key converter is set by a test.
@Connection('sqlite')
@Model('ru_odd')
@AuditReads({ trail: TRAIL })
class RuOdd extends ModelBase<RuOdd> {
  @Primary()
  public Id: string;

  public Holder: string;
}

class Throwing extends ValueConverter {
  public toDB(value: unknown): unknown {
    return value;
  }

  public fromDB(): unknown {
    throw new Error('cannot read');
  }
}

class Trail extends AuditTrailTableMigration {
  protected override table(): string {
    return 'audit_ru_reads';
  }
}

const SILENT = { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'trace', target: 'Empty' }] };

// SQLite only, without the package's harness, which also opens PGlite and any server that answers.
describe('read audit of a key with a converter (sqlite)', function () {
  this.timeout(60000);
  let app: TestApp;
  let driver: OrmDriver;

  const subjects = async () => (await audit().trail(TRAIL).since(0)).map((e) => e.subject?.id);

  before(async () => {
    app = await createTestApp({
      config: {
        logger: SILENT,
        db: { DefaultConnection: 'sqlite', StrictTableCheck: false, Connections: [{ Driver: 'orm-driver-sqlite', Name: 'sqlite', Filename: ':memory:' }] },
        audit: { trails: { [TRAIL]: { table: 'audit_ru_reads', onFailure: 'reject' } } },
      },
    });
    const { orm } = await migrateTestDatabase(app.container);
    driver = orm.Connections.get('sqlite')!;
    await new Trail().up(driver);
    await driver.schema().createTable('ru_badge', (t) => {
      t.uuid('Id').primaryKey();
      t.string('Holder');
    });
    await driver.schema().createTable('ru_counter', (t) => {
      t.int('Id').primaryKey();
      t.string('Holder');
    });
    await driver.schema().createTable('ru_named', (t) => {
      t.string('Id', 32).primaryKey();
      t.string('Holder');
    });
    await driver.schema().createTable('ru_dated', (t) => {
      t.dateTime('Id').primaryKey();
      t.string('Holder');
    });
    await driver.schema().raw('CREATE TABLE ru_pair (A BLOB, B INTEGER, Holder TEXT, PRIMARY KEY (A, B))');
    await driver.schema().raw('CREATE TABLE ru_odd (Id TEXT PRIMARY KEY, Holder TEXT)');
    await (await DI.resolve(Orm)).reloadTableInfo({ models: [RuBadge, RuCounter, RuNamed, RuDated, RuPair, RuOdd] });
    await RuBadge.insert({ Id: U1, Holder: 'Ada' });
    await RuBadge.insert({ Id: U2, Holder: 'Bo' });
    await RuCounter.insert({ Id: 7, Holder: 'Ada' });
    await RuNamed.insert({ Id: 'k1', Holder: 'Ada' });
    await RuPair.insert({ A: U1, B: 2, Holder: 'Ada' });
    await driver.schema().raw("INSERT INTO ru_odd (Id, Holder) VALUES ('r1', 'Ada')");
    await driver.schema().raw("INSERT INTO ru_dated (Id, Holder) VALUES ('2026-01-02 03:04:05', 'Ada')");
  });

  after(async () => {
    await app?.dispose();
  });

  beforeEach(async () => {
    await driver.del().from('audit_ru_reads').where(true);
  });

  it('finds the read of a @Uuid() row by row.audit() and Model.audit().of()', async () => {
    const row = await RuBadge.get(U1);
    await audit().flush();

    expect(await subjects()).to.deep.eq([U1]);
    expect((await row.audit(TRAIL).entries()).map((e) => e.subject?.id)).to.deep.eq([U1]);
    expect((await RuBadge.audit(TRAIL).of(U1)).map((e) => e.subject?.id)).to.deep.eq([U1]);
  });

  it('keeps the reads of another @Uuid() row apart', async () => {
    const row = await RuBadge.get(U1);
    await RuBadge.get(U2);
    await RuBadge.get(U2);
    await audit().flush();

    expect((await row.audit(TRAIL).entries()).map((e) => e.subject?.id)).to.deep.eq([U1]);
    expect((await RuBadge.audit(TRAIL).of(U2)).map((e) => e.subject?.id)).to.deep.eq([U2, U2]);
  });

  it('records an integer and a string key as before', async () => {
    await RuCounter.get(7);
    await RuNamed.get('k1');
    await audit().flush();

    expect(await subjects()).to.deep.eq(['7', 'k1']);
  });

  it('records a key whose converter gives no subject text as the database returns it', async () => {
    await RuDated.where('Holder', 'Ada');
    await audit().flush();

    expect(await subjects()).to.deep.eq(['2026-01-02 03:04:05']);
  });

  it('names a composite key part by part, in key order', async () => {
    await RuPair.where('Holder', 'Ada');
    await audit().flush();

    expect(await subjects()).to.deep.eq([`${U1}:2`]);
  });

  it('records a key whose converter throws as the database returns it, and the read goes on', async () => {
    const column = findColumn(extractModelDescriptor(RuOdd)?.Columns, 'Id')!;
    column.Converter = new Throwing();
    try {
      expect(await RuOdd.where('Holder', 'Ada').asRaw<unknown[]>()).to.have.length(1);
    } finally {
      column.Converter = undefined;
    }
    await audit().flush();

    expect(await subjects()).to.deep.eq(['r1']);
  });
});
