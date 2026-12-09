import { DI } from '@spinajs/di';
import { InvalidOperation } from '@spinajs/exceptions';
import { BelongsTo, Connection, Model, ModelBase, Primary, QueryContext } from '@spinajs/orm';
import type { SingleRelation } from '@spinajs/orm';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import 'mocha';
import { SqliteOrmDriver } from '../src/index.js';
import { db } from './common.js';
import { bootUow, captureStatements, registerUowConnection } from './uowFixture.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

@Connection('sqlite')
@Model('spn_owner')
class SpnOwner extends ModelBase<SpnOwner> {
  @Primary()
  public Id: number;
}

// owner_id INTEGER NULL
@Connection('sqlite')
@Model('spn_owned')
class SpnOwned extends ModelBase<SpnOwned> {
  @Primary()
  public Id: number;

  public owner_id: number | null | undefined;

  @BelongsTo(SpnOwner, 'owner_id')
  public Owner: SingleRelation<SpnOwner>;
}

// owner_id INTEGER NOT NULL
@Connection('sqlite')
@Model('spn_nn')
class SpnNotNull extends ModelBase<SpnNotNull> {
  @Primary()
  public Id: number;

  public owner_id: number | undefined;

  @BelongsTo(SpnOwner, 'owner_id')
  public Owner: SingleRelation<SpnOwner>;
}

async function run(sql: string): Promise<void> {
  const connection = db().Connections.get('sqlite');
  if (!(connection instanceof SqliteOrmDriver)) {
    throw new Error('the sqlite connection is not booted');
  }
  await connection.executeOnDb(sql, [], QueryContext.Schema);
}

/** The statements `fn` sends that read the owner table. */
async function ownerReads(fn: () => PromiseLike<unknown>): Promise<string[]> {
  const capture = captureStatements();
  try {
    await fn();
    return capture.statements.map((s) => s.expression).filter((sql) => sql.includes('spn_owner'));
  } finally {
    capture.restore();
  }
}

describe('sqlite SingleRelation.populate() with an owner whose foreign key is not set', function () {
  this.timeout(30000);

  before(async () => {
    registerUowConnection();
    await bootUow();
    await run('CREATE TABLE spn_owner (Id INTEGER PRIMARY KEY)');
    await run('CREATE TABLE spn_owned (Id INTEGER PRIMARY KEY, owner_id INTEGER NULL)');
    await run('CREATE TABLE spn_nn (Id INTEGER PRIMARY KEY, owner_id INTEGER NOT NULL)');
    await db().reloadTableInfo();
    await run('INSERT INTO spn_owner VALUES (1), (2), (3)');
    await run('INSERT INTO spn_owned VALUES (1, NULL), (2, 3)');
  });

  after(() => {
    DI.clearCache();
  });

  it('leaves Value undefined without a query for a nullable key that is undefined', async () => {
    const owned = new SpnOwned({ Id: 9 });
    // a new model fills the column's default, null; a select that leaves the column out gives undefined
    owned.owner_id = undefined;

    expect(await ownerReads(() => owned.Owner.populate())).to.deep.eq([]);
    expect(owned.Owner.Value).to.eq(undefined);
    expect(owned.Owner.Populated).to.eq(true);
  });

  it('gives null without a query for a nullable key that is null, and a save() after it writes nothing', async () => {
    const owned = await SpnOwned.where('Id', 1).first();

    expect(await ownerReads(() => owned.Owner.populate())).to.deep.eq([]);
    expect(owned.Owner.Value).to.eq(null);

    const capture = captureStatements();
    try {
      await owned.save();
      expect(capture.statements.map((s) => s.expression)).to.deep.eq([]);
    } finally {
      capture.restore();
    }
  });

  it('keeps the stored key of a row whose key is unset: a save() after populate() writes nothing', async () => {
    const owned = await SpnOwned.where('Id', 2).first();
    owned.owner_id = undefined;

    expect(await ownerReads(() => owned.Owner.populate())).to.deep.eq([]);
    expect(owned.Owner.Value).to.eq(undefined);

    const capture = captureStatements();
    try {
      await owned.save();
      expect(capture.statements.filter((s) => s.context !== QueryContext.Select).map((s) => s.expression)).to.deep.eq([]);
    } finally {
      capture.restore();
    }
    const stored = await SpnOwned.where('Id', 2).first();
    expect(stored.owner_id).to.eq(3);
  });

  it('refuses a key that is not nullable and not set, without a query', async () => {
    const owned = new SpnNotNull({ Id: 9 });
    owned.owner_id = undefined;
    let refusal: Promise<void> | undefined;

    expect(await ownerReads(() => (refusal = owned.Owner.populate()).catch(() => undefined))).to.deep.eq([]);
    await expect(refusal).to.be.rejectedWith(InvalidOperation, 'cannot populate Owner of SpnNotNull: its owner_id is not set');
  });

  it('still loads the row a set key names', async () => {
    const owned = await SpnOwned.where('Id', 2).first();
    await owned.Owner.populate();

    expect(owned.Owner.Value?.Id).to.eq(3);
  });
});
