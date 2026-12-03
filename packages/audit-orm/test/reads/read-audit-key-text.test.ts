import '@spinajs/log';
import '@spinajs/orm-sqlite';
import 'mocha';
import * as chai from 'chai';
import { DateTime as Instant } from 'luxon';
import { audit } from '@spinajs/audit';
import { DI } from '@spinajs/di';
import { Connection, DateTime, Model, ModelBase, Orm, Primary, Uuid } from '@spinajs/orm';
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
    await (await DI.resolve(Orm)).reloadTableInfo({ models: [RuBadge, RuCounter, RuNamed, RuDated] });
    await RuBadge.insert({ Id: U1, Holder: 'Ada' });
    await RuBadge.insert({ Id: U2, Holder: 'Bo' });
    await RuCounter.insert({ Id: 7, Holder: 'Ada' });
    await RuNamed.insert({ Id: 'k1', Holder: 'Ada' });
    await driver.schema().raw("INSERT INTO ru_dated (Id, Holder) VALUES ('2026-01-02 03:04:05', 'Ada')");
  });

  after(async () => {
    await app?.dispose();
  });

  beforeEach(async () => {
    await driver.del().from('audit_ru_reads');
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
});
