import '@spinajs/log';
import '@spinajs/orm-sqlite';
import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { AuditConfigError, audit } from '@spinajs/audit';
import { DI } from '@spinajs/di';
import { Connection, Model, ModelBase, Orm, Primary } from '@spinajs/orm';
import type { OrmDriver } from '@spinajs/orm';
import { migrateTestDatabase } from '@spinajs/orm/testing';
import { createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';

import { Auditable, AuditReads, AuditTrailTableMigration, auditSubjectId } from '../../src/index.js';
import type { AuditableModel, AuditableRow } from '../../src/index.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

const TRAIL = 'rk_reads';

// node-sqlite3 reads an INTEGER above 2^53 as a rounded number: 9007199254740993 arrives as 9007199254740992.
@Connection('sqlite')
@Model('rk_big')
@Auditable()
@AuditReads({ trail: TRAIL })
class RkBig extends ModelBase<RkBig> {
  declare static audit: AuditableModel['audit'];
  declare audit: AuditableRow['audit'];

  @Primary()
  public Id: number;

  public Holder: string;
}

class Trail extends AuditTrailTableMigration {
  protected override table(): string {
    return 'audit_rk_reads';
  }
}

const SILENT = { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'trace', target: 'Empty' }] };

// SQLite only, without the package's harness, which also opens PGlite and any server that answers.
describe('read audit of an integer key above the safe range (sqlite)', function () {
  this.timeout(60000);
  let app: TestApp;
  let driver: OrmDriver;

  const events = async () => (await audit().trail(TRAIL).since(0)).map((e) => ({ id: e.subject?.id, data: e.data }));

  before(async () => {
    app = await createTestApp({
      config: {
        logger: SILENT,
        db: { DefaultConnection: 'sqlite', StrictTableCheck: false, Connections: [{ Driver: 'orm-driver-sqlite', Name: 'sqlite', Filename: ':memory:' }] },
        audit: { trails: { [TRAIL]: { table: 'audit_rk_reads', onFailure: 'reject' } } },
      },
    });
    const { orm } = await migrateTestDatabase(app.container);
    driver = orm.Connections.get('sqlite')!;
    await new Trail().up(driver);
    await driver.schema().raw('CREATE TABLE rk_big (Id INTEGER PRIMARY KEY, Holder TEXT)');
    await driver.schema().raw("INSERT INTO rk_big (Id, Holder) VALUES (5, 'small'), (9007199254740991, 'max'), (9007199254740992, 'near'), (9007199254740993, 'big')");
    await (await DI.resolve(Orm)).reloadTableInfo({ models: [RkBig] });
  });

  after(async () => {
    await app?.dispose();
  });

  beforeEach(async () => {
    await driver.del().from('audit_rk_reads').where(true);
  });

  it('records the read of a row above the safe range without a row id, not under its rounded neighbour', async () => {
    await RkBig.where('Holder', 'big');
    await audit().flush();

    expect(await events()).to.deep.eq([{ id: undefined, data: { columns: ['*'], rows: 1, filter: [{ column: 'Holder', operator: '=' }], keyless: true } }]);
    expect((await RkBig.audit(TRAIL).of('9007199254740992')).length).to.eq(0);
  });

  it('refuses to look a row up by a number above the safe range', async () => {
    const near = await RkBig.where('Holder', 'near').first();

    expect(() => near.audit(TRAIL)).to.throw(AuditConfigError, 'audit: the primary key of this RkBig is 9007199254740992, a number outside the safe integer range that may have been rounded; read the key as a string or a bigint');
    await expect(RkBig.audit(TRAIL).of(9007199254740992)).to.be.rejectedWith(AuditConfigError, 'audit: Model.audit().of() got 9007199254740992, a number outside the safe integer range that may have been rounded; pass the key as a string or a bigint');
  });

  it('records a select that reads such a row among others as that one event for all of them', async () => {
    await RkBig.query().whereIn('Holder', ['small', 'big']);
    await audit().flush();

    expect(await events()).to.deep.eq([{ id: undefined, data: { columns: ['*'], rows: 2, filter: [{ statement: 'SqliteInStatement' }], keyless: true } }]);
    expect((await RkBig.audit(TRAIL).of('5')).length).to.eq(0);
  });

  it('records safe integer keys as before', async () => {
    await RkBig.where('Holder', 'small');
    await RkBig.where('Holder', 'max');
    await audit().flush();

    expect((await events()).map((e) => e.id)).to.deep.eq(['5', '9007199254740991']);
  });

  it('keeps the exact text of a bigint or a string key above the safe range', () => {
    expect([9007199254740993n, '9007199254740993', 9007199254740991, 9007199254740992, -9007199254740992].map(auditSubjectId)).to.deep.eq(['9007199254740993', '9007199254740993', '9007199254740991', undefined, undefined]);
  });
});
