import { DI, Injectable } from '@spinajs/di';
// SingleRelation is a value import: the decorator reads it from the emitted property type.
import { BelongsTo, Connection, Model, ModelBase, Primary, QueryContext, QueryMiddleware, SelectQueryBuilder, SingleRelation, SoftDelete } from '@spinajs/orm';
import type { ICompilerOutput, IWhereBuilder, QueryBuilder } from '@spinajs/orm';
import { expect } from 'chai';
import { DateTime } from 'luxon';
import 'mocha';
import { SqliteOrmDriver } from '../src/index.js';
import { db } from './common.js';
import { bootUow, registerUowConnection } from './uowFixture.js';

@Connection('sqlite')
@Model('wnb_owner')
class WnbOwner extends ModelBase {
  @Primary()
  public Id: number;

  public Name: string;

  public Tenant: string;

  @SoftDelete()
  public DeletedAt: DateTime;
}

@Connection('sqlite')
@Model('wnb_pet')
class WnbPet extends ModelBase {
  @Primary()
  public Id: number;

  public Name: string;

  public owner_id: number | null;

  @BelongsTo(WnbOwner, 'owner_id', 'Id')
  public Owner: SingleRelation<WnbOwner>;
}

/** Stands in for a tenant scope: every query of the owner model sees tenant `a` only. */
@Injectable(QueryMiddleware)
export class WnbTenantMiddleware extends QueryMiddleware {
  public afterQueryCreation(query: QueryBuilder): void {
    if (query instanceof SelectQueryBuilder && query.Model === WnbOwner) {
      query.where('Tenant', 'a');
    }
  }

  public beforeQueryExecution(): void {}
}

const ids = (rows: ReadonlyArray<{ Id: number }>) => rows.map((r) => Number(r.Id)).sort((a, b) => a - b);

function sql(query: { toDB(): ICompilerOutput | ICompilerOutput[] }): string {
  const out = query.toDB();
  return String((Array.isArray(out) ? out[0] : out).expression);
}

async function correct(statement: string): Promise<number[]> {
  const driver = db().Connections.get('sqlite');
  if (!(driver instanceof SqliteOrmDriver)) throw new Error('the sqlite connection is not registered');
  const rows = await driver.executeOnDb(statement, [], QueryContext.Select);
  if (!Array.isArray(rows)) throw new Error('executeOnDb returned no rows');
  return rows.map((r: { Id: unknown }) => Number(r.Id)).sort((a, b) => a - b);
}

const namedKeep = function (this: IWhereBuilder<unknown>) {
  this.where('Name', 'keep');
};

const VISIBLE_OWNER = "SELECT 1 FROM wnb_owner o WHERE o.DeletedAt IS NULL AND o.Tenant = 'a' AND o.Id = p.owner_id";
const VISIBLE_KEEP = `${VISIBLE_OWNER} AND o.Name = 'keep'`;

// Owners: 1 keep/a, 2 other/a, 3 keep/b (another tenant), 4 keep/a soft-deleted.
// Pets: 1 -> owner 1, 2 -> owner 2, 3 -> no owner, 4 -> owner 3, 5 -> owner 4, 6 -> owner 99 (missing).
describe('whereNotExists on a belongsTo keeps the rows without a parent', function () {
  this.timeout(30000);

  before(() => registerUowConnection());

  beforeEach(async () => {
    await bootUow();
    const sqlite = db().Connections.get('sqlite')!;
    const schema = sqlite.schema();
    await schema.createTable('wnb_owner', (t) => {
      t.int('Id').primaryKey().autoIncrement();
      t.string('Name');
      t.string('Tenant');
      t.dateTime('DeletedAt');
    });
    await schema.createTable('wnb_pet', (t) => {
      t.int('Id').primaryKey().autoIncrement();
      t.string('Name');
      t.int('owner_id');
    });
    await db().reloadTableInfo();

    await sqlite
      .insert()
      .into('wnb_owner')
      .values([
        { Id: 1, Name: 'keep', Tenant: 'a', DeletedAt: null },
        { Id: 2, Name: 'other', Tenant: 'a', DeletedAt: null },
        { Id: 3, Name: 'keep', Tenant: 'b', DeletedAt: null },
        { Id: 4, Name: 'keep', Tenant: 'a', DeletedAt: DateTime.utc().toISO() },
      ]);
    await sqlite
      .insert()
      .into('wnb_pet')
      .values([
        { Id: 1, Name: 'p1', owner_id: 1 },
        { Id: 2, Name: 'p2', owner_id: 2 },
        { Id: 3, Name: 'p3', owner_id: null },
        { Id: 4, Name: 'p4', owner_id: 3 },
        { Id: 5, Name: 'p5', owner_id: 4 },
        { Id: 6, Name: 'p6', owner_id: 99 },
      ]);
  });

  afterEach(() => DI.clearCache());

  it('without a callback keeps the rows whose foreign key is NULL', async () => {
    expect(sql(WnbPet.query().whereNotExists('Owner'))).to.eq('SELECT * FROM `wnb_pet` WHERE `owner_id` IS NULL');
    expect(ids(await WnbPet.query().whereNotExists('Owner')))
      .to.deep.equal([3])
      .and.to.deep.equal(await correct('SELECT p.Id FROM wnb_pet p WHERE p.owner_id IS NULL'));
  });

  it('with a callback keeps the rows without a visible parent that matches it', async () => {
    expect(sql(WnbPet.query().whereNotExists('Owner', namedKeep))).to.eq(
      "SELECT * FROM `wnb_pet` WHERE NOT EXISTS ( SELECT * FROM `wnb_owner` as `wnb_owner_exists` WHERE `wnb_owner_exists`.`Tenant` = ? AND `wnb_owner_exists`.`DeletedAt` IS NULL AND `wnb_owner_exists`.`Name` = ? AND `wnb_owner_exists`.`Id` = `wnb_pet`.`owner_id` )",
    );
    // Pet 4 (parent in another tenant), 5 (parent soft-deleted) and 6 (parent missing) count as without one: the
    // tenant and soft-delete conditions stay inside the sub-query and are not negated with it.
    expect(ids(await WnbPet.query().whereNotExists('Owner', namedKeep)))
      .to.deep.equal([2, 3, 4, 5, 6])
      .and.to.deep.equal(await correct(`SELECT p.Id FROM wnb_pet p WHERE NOT EXISTS (${VISIBLE_KEEP})`));
    expect(ids(await WnbPet.query().whereNotExists('Owner', function () {})))
      .to.deep.equal([3, 4, 5, 6])
      .and.to.deep.equal(await correct(`SELECT p.Id FROM wnb_pet p WHERE NOT EXISTS (${VISIBLE_OWNER})`));
  });

  it('whereExist is unchanged and stays the complement', async () => {
    expect(sql(WnbPet.query().whereExist('Owner'))).to.eq('SELECT * FROM `wnb_pet` WHERE `owner_id` IS NOT NULL');
    expect(ids(await WnbPet.query().whereExist('Owner'))).to.deep.equal([1, 2, 4, 5, 6]);
    expect(sql(WnbPet.query().whereExist('Owner', namedKeep))).to.eq(
      "SELECT * FROM `wnb_pet` WHERE `owner_id` IS NOT NULL AND EXISTS ( SELECT * FROM `wnb_owner` as `wnb_owner_exists` WHERE `wnb_owner_exists`.`Tenant` = ? AND `wnb_owner_exists`.`DeletedAt` IS NULL AND `wnb_owner_exists`.`Name` = ? AND `wnb_owner_exists`.`Id` = `wnb_pet`.`owner_id` )",
    );
    expect(ids(await WnbPet.query().whereExist('Owner', namedKeep)))
      .to.deep.equal([1])
      .and.to.deep.equal(await correct(`SELECT p.Id FROM wnb_pet p WHERE EXISTS (${VISIBLE_KEEP})`));
  });

  it('inside an OR group', async () => {
    const noOwner = await WnbPet.where('Name', 'p2').orWhere(function () {
      this.whereNotExists('Owner');
    });
    expect(ids(noOwner))
      .to.deep.equal([2, 3])
      .and.to.deep.equal(await correct("SELECT p.Id FROM wnb_pet p WHERE p.Name = 'p2' OR (p.owner_id IS NULL)"));

    const noKeepOwner = await WnbPet.where('Name', 'p1').orWhere(function () {
      this.whereNotExists('Owner', namedKeep);
    });
    expect(ids(noKeepOwner))
      .to.deep.equal([1, 2, 3, 4, 5, 6])
      .and.to.deep.equal(await correct(`SELECT p.Id FROM wnb_pet p WHERE p.Name = 'p1' OR (NOT EXISTS (${VISIBLE_KEEP}))`));
  });

  it('combined with whereExist of the same relation', async () => {
    expect(ids(await WnbPet.query().whereExist('Owner').whereNotExists('Owner'))).to.deep.equal([]);
    expect(ids(await WnbPet.query().whereExist('Owner').whereNotExists('Owner', namedKeep)))
      .to.deep.equal([2, 4, 5, 6])
      .and.to.deep.equal(await correct(`SELECT p.Id FROM wnb_pet p WHERE p.owner_id IS NOT NULL AND NOT EXISTS (${VISIBLE_KEEP})`));
    expect(ids(await WnbPet.query().whereExist('Owner', namedKeep).whereNotExists('Owner'))).to.deep.equal([]);
  });
});
