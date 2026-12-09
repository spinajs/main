import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import 'mocha';
import { trailConfig } from '@spinajs/audit';
import { AuditTrailTableMigration } from '@spinajs/audit-orm';
import { HistoryConfigError, registerHistory } from '../src/index.js';
import { HistoryDb } from './support/db.js';
import type { TrackedClass } from './support/db.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

class TrailTable extends AuditTrailTableMigration {
  constructor(private readonly name: string) {
    super();
  }

  protected override table(): string {
    return this.name;
  }
}

// Text keys hold the exact ids PostgreSQL, PGlite and SQL Server give a BIGINT key; a JavaScript number cannot.
const NEAR = '9007199254740992';
const BIG = '9007199254740993';
const refused = (n: string) => `orm-history: ${n} is a number outside the safe integer range that may have been rounded; pass the key as a string or a bigint`;

describe('history of a key above the safe integer range', function () {
  this.timeout(60000);
  const trail = HistoryDb.trailOn('sqlite');
  let db: HistoryDb;
  let table: TrailTable;
  let Ledger: TrackedClass;

  const statuses = async (id: string | bigint) => (await Ledger.history().of(id)).map((e) => e.after?.status);

  before(async () => {
    db = await HistoryDb.open();
  });

  after(async () => {
    await db?.close();
  });

  beforeEach(async () => {
    table = new TrailTable(trailConfig(trail).table);
    await table.down(db.driver('sqlite'));
    await table.up(db.driver('sqlite'));
    Ledger = await db.define({ name: 'Ledger', table: 'ledger', columns: { status: 'TEXT' }, decorate: (c) => registerHistory(c, { trail }) }, 'sqlite');
    await Ledger.insert({ id: NEAR, status: 'near' });
    await Ledger.insert({ id: BIG, status: 'big' });
  });

  afterEach(async () => {
    await db.clear();
    await table.down(db.driver('sqlite'));
  });

  it('refuses of() of such a number instead of reading the neighbour', async () => {
    await expect(Ledger.history().of(2 ** 53)).to.be.rejectedWith(HistoryConfigError, refused(NEAR));
  });

  it('refuses asOf() of such a number', async () => {
    await expect(Ledger.history().asOf(2 ** 53, new Date())).to.be.rejectedWith(HistoryConfigError, refused(NEAR));
  });

  it("refuses forget() of such a number, and the neighbour's history stays", async () => {
    await expect(Ledger.history().forget(2 ** 53)).to.be.rejectedWith(HistoryConfigError, refused(NEAR));

    expect(await statuses(NEAR)).to.deep.eq(['near']);
    expect(await statuses(BIG)).to.deep.eq(['big']);
  });

  it('refuses a negative number and a large float the same way', async () => {
    await expect(Ledger.history().forget(-(2 ** 53))).to.be.rejectedWith(HistoryConfigError, refused('-9007199254740992'));
    await expect(Ledger.history().of(1e21)).to.be.rejectedWith(HistoryConfigError, refused('1e+21'));

    expect(await statuses(NEAR)).to.deep.eq(['near']);
  });

  it('refuses row.history() of a row whose key arrived as such a number', async () => {
    const row = await Ledger.get(NEAR);
    row.id = 2 ** 53;

    expect(() => row.history()).to.throw(
      HistoryConfigError,
      "orm-history: the key of this Ledger is 9007199254740992, a number outside the safe integer range that may have been rounded by the driver; read the key column as a string or a bigint (@Int64('string') or @Int64('bigint'))",
    );
  });

  it('reads the exact row by a string or a bigint key', async () => {
    expect(await statuses(BIG)).to.deep.eq(['big']);
    expect(await statuses(9007199254740993n)).to.deep.eq(['big']);
    expect(await statuses(NEAR)).to.deep.eq(['near']);
  });

  it('still reads a safe integer key', async () => {
    await expect(Ledger.history().of(Number.MAX_SAFE_INTEGER)).to.eventually.deep.eq([]);
  });
});
