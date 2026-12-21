import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { Class, DI, IContainer } from '@spinajs/di';
import '@spinajs/log';
import { Connection, ConnectionSessionSettings, ConnectionState, DataException, DefaultReplicaRouter, HasMany, Migration, Model, ModelBase, Orm, OrmDriver, OrmMigration, OrmMigrator, Primary, QueryContext, readYourWrites, Relation, ReplicaRouter, resolveMigrationTool } from '@spinajs/orm';
import type { IQueryMiddleware } from '@spinajs/orm';
import { expect } from 'chai';
import _ from 'lodash';
import 'mocha';
import { existsSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import sinon from 'sinon';
import sqlite3 from 'sqlite3';
import { SqliteOrmDriver } from '../src/index.js';
import { mergeArrays } from './util.js';

const PRIMARY_FILE = join(process.cwd(), 'test', 'routed-primary.sqlite');
const REPLICA_FILE = join(process.cwd(), 'test', 'routed-replica.sqlite');
const OTHER_REPLICA_FILE = join(process.cwd(), 'test', 'routed-other-replica.sqlite');

function removeFiles(): void {
  for (const file of [PRIMARY_FILE, REPLICA_FILE, OTHER_REPLICA_FILE].flatMap((f) => [f, `${f}-wal`, `${f}-shm`])) {
    if (existsSync(file)) {
      unlinkSync(file);
    }
  }
}

class RoutedConf extends FrameworkConfiguration {
  public async resolve(): Promise<void> {
    await super.resolve();
    _.mergeWith(
      this.Config,
      {
        logger: { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'error', target: 'Empty' }] },
        db: {
          StrictTableCheck: false,
          Connections: [{ Driver: 'orm-driver-sqlite', Name: 'routed', Filename: PRIMARY_FILE, Replicas: [{ Filename: REPLICA_FILE }] }],
        },
      },
      mergeArrays,
    );
  }
}

/** Answers no settings, and records which connection asked: RLS settings must reach a replica as they reach the primary. */
class RecordingSettings extends ConnectionSessionSettings {
  public static asked: string[] = [];

  public settings(driver: OrmDriver): Promise<undefined> {
    RecordingSettings.asked.push(driver.Options.Name);
    return Promise.resolve(undefined);
  }
}

@Connection('routed')
@Model('routed_mark')
class RoutedMark extends ModelBase {
  @Primary()
  public Id: number;

  public Body: string;

  public note_id: number;
}

@Connection('routed')
@Model('routed_note')
class RoutedNote extends ModelBase {
  @Primary()
  public Id: number;

  public Body: string;

  public item_id: number;

  @HasMany(RoutedMark, { foreignKey: 'note_id', primaryKey: 'Id' })
  public Marks: Relation<RoutedMark, RoutedNote>;
}

@Connection('routed')
@Model('routed_item')
class RoutedItem extends ModelBase {
  @Primary()
  public Id: number;

  public Name: string;

  @HasMany(RoutedNote, { foreignKey: 'item_id', primaryKey: 'Id' })
  public Notes: Relation<RoutedNote, RoutedItem>;
}

/** A test stands in for the health check and for withReconnect giving up. */
class StatefulSqliteDriver extends SqliteOrmDriver {
  public forceState(state: ConnectionState): void {
    this.Lifecycle.setState(state);
  }
}

function setStateOf(driver: OrmDriver, state: ConnectionState): void {
  if (!(driver instanceof StatefulSqliteDriver)) {
    throw new Error('booted without StatefulSqliteDriver');
  }
  driver.forceState(state);
}

/** What withReconnect leaves behind when its retries ran out: the driver Disconnected, the transport error rethrown. */
function connectionLost(driver: OrmDriver): Promise<never> {
  setStateOf(driver, ConnectionState.Disconnected);
  return Promise.reject(Object.assign(new Error('connection lost'), { code: 'ECONNRESET' }));
}

async function readName(): Promise<string> {
  return (await RoutedItem.where({ Id: 1 }).firstOrFail()).Name;
}

/** A builder middleware that runs `during` while the relations of the select's rows load. */
function whileRelationsLoad(during: () => Promise<void>): IQueryMiddleware<RoutedItem[]> {
  return { afterQuery: (rows) => rows, modelCreation: () => null, afterHydration: during };
}

/** What a migration's `data()` and its non-transactional `down()` read through the model, right after the DDL. */
const migrationReads: Record<string, string> = {};

function defineSeedMigration(): Class<OrmMigration> {
  @Migration('routed')
  class RoutedSeed_2026_11_08_00_00_00 extends OrmMigration {
    public transaction = false;

    public async up(): Promise<void> {}

    public async down(): Promise<void> {
      migrationReads.down = await readName();
    }

    public async data(): Promise<void> {
      migrationReads.data = await readName();
    }
  }

  return RoutedSeed_2026_11_08_00_00_00;
}

async function writePrimary(name: string): Promise<void> {
  const item = await RoutedItem.where({ Id: 1 }).onPrimary().firstOrFail();
  item.Name = name;
  await item.update();
}

/**
 * Booted in a child container that isolates singletons, as `createTestApp` does: the router is cached there, and a
 * builder that asked the root `DI` for it would find nothing and silently read the primary.
 */
describe('read replicas on sqlite', function () {
  this.timeout(30000);

  let container: IContainer;
  let orm: Orm;
  let primary: OrmDriver;
  let replica: OrmDriver;
  let seed: Class<OrmMigration>;
  let migrator: OrmMigrator;

  const setReplicaState = (state: ConnectionState): void => setStateOf(replica, state);

  before(async () => {
    seed = defineSeedMigration();
    removeFiles();
    DI.clearCache();
    container = DI.child({ isolateSingletons: true });
    container.register(RoutedConf).as(Configuration);
    container.register(StatefulSqliteDriver).as('orm-driver-sqlite');
    container.register(RecordingSettings).as(ConnectionSessionSettings);

    // the tool's Orm: the seed migration is registered and runs only in its test
    migrator = await resolveMigrationTool(container);
    orm = migrator.Orm;
    primary = orm.Connections.get('routed')!;
    replica = orm.Replicas.get('routed')![0];

    for (const [driver, name] of [
      [primary, 'primary'],
      [replica, 'replica'],
    ] as Array<[OrmDriver, string]>) {
      await driver.schema().createTable('routed_item', (t) => {
        t.int('Id').primaryKey();
        t.string('Name');
      });
      await driver.insert().into('routed_item').values({ Id: 1, Name: name });
      await driver.schema().createTable('routed_note', (t) => {
        t.int('Id').primaryKey();
        t.int('item_id');
        t.string('Body');
      });
      await driver.insert().into('routed_note').values({ Id: 1, item_id: 1, Body: name });
      await driver.schema().createTable('routed_mark', (t) => {
        t.int('Id').primaryKey();
        t.int('note_id');
        t.string('Body');
      });
      await driver.insert().into('routed_mark').values({ Id: 1, note_id: 1, Body: name });
    }
    await orm.reloadTableInfo();
  });

  afterEach(async () => {
    await primary.update().in('routed_item').update({ Name: 'primary' }).where({ Id: 1 });
  });

  after(async () => {
    await orm?.dispose();
    DI.unregister(seed);
    container.unregister(RoutedConf);
    container.clearCache();
    DI.clearCache();
    removeFiles();
  });

  it('reads a model select from the replica', async () => {
    expect(await readName()).to.eq('replica');
  });

  it('finds the router in the container that booted the Orm, not in the root', () => {
    expect(DI.get(ReplicaRouter)).to.eq(undefined);
    expect(container.get(ReplicaRouter)).to.be.instanceOf(DefaultReplicaRouter);
    expect(primary.Container.get(ReplicaRouter)).to.eq(container.get(ReplicaRouter));
  });

  it('reads the primary with onPrimary()', async () => {
    expect((await RoutedItem.where({ Id: 1 }).onPrimary().firstOrFail()).Name).to.eq('primary');
  });

  it('reads its own write inside a read-your-writes scope, and the replica again outside it', async () => {
    await readYourWrites(async () => {
      expect(await readName()).to.eq('replica');
      await writePrimary('written');
      expect(await readName()).to.eq('written');
    });

    expect(await readName()).to.eq('replica');
  });

  it('reads the primary inside a transaction', async () => {
    expect(await primary.transaction(() => readName())).to.eq('primary');
  });

  it('keeps reading the replica after a write when StickyPrimary is off', async () => {
    primary.Options.StickyPrimary = 'off';
    try {
      await readYourWrites(async () => {
        await writePrimary('written');
        expect(await readName()).to.eq('replica');
      });
    } finally {
      primary.Options.StickyPrimary = undefined;
    }
  });

  it('reads the primary when ReadPreference is primary', async () => {
    primary.Options.ReadPreference = 'primary';
    try {
      expect(await readName()).to.eq('primary');
    } finally {
      primary.Options.ReadPreference = undefined;
    }
  });

  it('reads the primary while the replica is unhealthy', async () => {
    setReplicaState(ConnectionState.Degraded);
    try {
      expect(await readName()).to.eq('primary');
    } finally {
      setReplicaState(ConnectionState.Connected);
    }
  });

  it('reads the primary for a row-locking select outside a transaction', async () => {
    expect((await RoutedItem.where({ Id: 1 }).forUpdate().firstOrFail()).Name).to.eq('primary');
  });

  it("reads the primary in a migration's data() and in its down() outside a transaction", async () => {
    await migrator.migrate({ name: seed.name });
    await migrator.Runner.down(seed.name);

    expect(migrationReads).to.deep.equal({ data: 'primary', down: 'primary' });
  });

  it('runs a raw driver select on the driver it was taken from', async () => {
    const rows = (await primary.select().from('routed_item').where({ Id: 1 })) as Array<{ Name: string }>;

    expect(rows[0].Name).to.eq('primary');
  });

  it('streams a model select from the replica', async () => {
    const names: string[] = [];
    for await (const item of RoutedItem.select().order('Id').stream()) {
      names.push(item.Name);
    }

    expect(names).to.deep.equal(['replica']);
  });

  it('reads every keyset page of one stream from the same connection', async () => {
    const router = container.get(ReplicaRouter)!;
    await primary.insert().into('routed_item').values({ Id: 2, Name: 'primary' });
    await replica.insert().into('routed_item').values({ Id: 2, Name: 'replica' });
    router.register(primary, [replica, primary]);
    try {
      const names: string[] = [];
      for await (const item of RoutedItem.select().order('Id').stream({ batchSize: 1 })) {
        names.push(item.Name);
      }

      expect(names).to.have.length(2);
      expect(new Set(names).size).to.eq(1);
    } finally {
      router.register(primary, [replica]);
      for (const driver of [primary, replica]) {
        await driver.del().from('routed_item').where({ Id: 2 });
      }
    }
  });

  it('asks the session settings providers on the replica that runs the select', async () => {
    RecordingSettings.asked = [];
    await readName();

    expect(RecordingSettings.asked).to.include(replica.Options.Name);
  });

  it('loads the relations of an onPrimary() select from the primary', async () => {
    const item = await RoutedItem.where({ Id: 1 }).onPrimary().populate('Notes').firstOrFail();

    expect(item.Notes.map((n) => n.Body)).to.deep.equal(['primary']);
  });

  it('loads nested relations from the connection of the root select', async () => {
    const item = await RoutedItem.where({ Id: 1 })
      .onPrimary()
      .populate('Notes', function () {
        this.populate('Marks');
      })
      .firstOrFail();

    expect(item.Notes.flatMap((n) => n.Marks.map((m) => m.Body))).to.deep.equal(['primary']);
  });

  it('reads the primary in a transaction opened while relations load', async () => {
    let inTransaction: string | undefined;
    const query = RoutedItem.where({ Id: 1 }).attachMiddleware(
      whileRelationsLoad(async () => {
        inTransaction = await primary.transaction(() => readName());
      }),
    );

    expect((await query.firstOrFail()).Name).to.eq('replica');
    expect(inTransaction).to.eq('primary');
  });

  it('reads its own write made while relations load', async () => {
    let afterWrite: string | undefined;
    await readYourWrites(async () => {
      const query = RoutedItem.where({ Id: 1 }).attachMiddleware(
        whileRelationsLoad(async () => {
          await writePrimary('written');
          afterWrite = await readName();
        }),
      );
      await query.firstOrFail();
    });

    expect(afterWrite).to.eq('written');
  });

  it('routes a relation load again once the connection of its owner is unhealthy', async () => {
    // registered before the populate compiles, so it runs before the relation middleware picks its connection
    const query = RoutedItem.where({ Id: 1 }).attachMiddleware(
      whileRelationsLoad(() => {
        setReplicaState(ConnectionState.Degraded);
        return Promise.resolve();
      }),
    );
    try {
      const item = await query.populate('Notes').firstOrFail();

      expect(item.Name).to.eq('replica');
      expect(item.Notes.map((n) => n.Body)).to.deep.equal(['primary']);
    } finally {
      setReplicaState(ConnectionState.Connected);
    }
  });

  it('loads the relations of a select from the connection that read its rows', async () => {
    const router = container.get(ReplicaRouter)!;
    router.register(primary, [replica, primary]);
    try {
      for (let i = 0; i < 4; i++) {
        const item = await RoutedItem.where({ Id: 1 }).populate('Notes').firstOrFail();
        expect(item.Notes.map((n) => n.Body)).to.deep.equal([item.Name]);
      }
    } finally {
      router.register(primary, [replica]);
    }
  });

  it('loads the relations of every stream batch from the stream connection', async () => {
    const router = container.get(ReplicaRouter)!;
    for (const [driver, name] of [
      [primary, 'primary'],
      [replica, 'replica'],
    ] as Array<[OrmDriver, string]>) {
      await driver.insert().into('routed_item').values({ Id: 2, Name: name });
      await driver.insert().into('routed_note').values({ Id: 2, item_id: 2, Body: name });
    }
    router.register(primary, [replica, primary]);
    try {
      const mismatched: number[] = [];
      let read = 0;
      for await (const item of RoutedItem.select().order('Id').populate('Notes').stream({ batchSize: 1 })) {
        read++;
        if (item.Notes.map((n) => n.Body).join() !== item.Name) {
          mismatched.push(item.Id);
        }
      }

      expect(read).to.eq(2);
      expect(mismatched).to.deep.equal([]);
    } finally {
      router.register(primary, [replica]);
      for (const driver of [primary, replica]) {
        await driver.del().from('routed_note').where({ Id: 2 });
        await driver.del().from('routed_item').where({ Id: 2 });
      }
    }
  });

  describe('the probe of a refused keyset cursor', () => {
    const orderBy: Array<['Id', 'asc']> = [['Id', 'asc']];

    interface SentSelect {
      on: string;
      sql: string;
      rows: Promise<unknown>;
    }

    beforeEach(async () => {
      // a lagging replica: rows 2 and 3 are on the primary only
      await primary.insert().into('routed_item').values([
        { Id: 2, Name: 'primary' },
        { Id: 3, Name: 'primary' },
      ]);
    });

    afterEach(async () => {
      await primary.del().from('routed_item').where('Id', '>', 1);
    });

    /** Every select `run` sends; the first, the page, is refused as postgres refuses a label outside an enum. */
    async function refusedPage(run: () => Promise<unknown>): Promise<SentSelect[]> {
      const sent: SentSelect[] = [];
      const stubs = [primary, replica].map((driver) => {
        if (!(driver instanceof SqliteOrmDriver)) {
          throw new Error('booted without SqliteOrmDriver');
        }
        const send = driver.executeOnDb.bind(driver);
        return sinon.stub(driver, 'executeOnDb').callsFake((sql: string, params: unknown[], context: QueryContext) => {
          if (!sql.startsWith('SELECT')) {
            return send(sql, params, context);
          }
          const rows = sent.length === 0 ? Promise.reject(new DataException('invalid input value')) : send(sql, params, context);
          sent.push({ on: driver === primary ? 'primary' : 'replica', sql, rows });
          return rows;
        });
      });
      try {
        let error: unknown;
        await run().catch((err: unknown) => (error = err));
        expect(error).to.be.instanceOf(DataException);
      } finally {
        stubs.forEach((s) => s.restore());
      }
      return sent;
    }

    const firstCursor = async () => (await RoutedItem.select().onPrimary().paginate({ orderBy, limit: 1 })).next ?? undefined;

    it('runs on the primary an onPrimary() page read, with the SQL of both unchanged', async () => {
      const after = await firstCursor();
      const page = RoutedItem.select().onPrimary();
      const sent = await refusedPage(() => page.paginate({ orderBy, limit: 1, after }));

      expect(sent.map(({ on, sql }) => [on, sql])).to.deep.equal([
        ['primary', 'SELECT * FROM `routed_item` WHERE ( ( `Id` > ? ) ) ORDER BY `Id` ASC LIMIT ?'],
        ['primary', 'SELECT `Id` FROM `routed_item` WHERE ( ( `Id` > ? ) ) LIMIT ?'],
      ]);
      expect(page.toDB()).to.have.property('expression', sent[0].sql);
    });

    it('runs on the primary a row-locking page read', async () => {
      const after = await firstCursor();
      const sent = await refusedPage(() => RoutedItem.select().forUpdate().paginate({ orderBy, limit: 1, after }));

      expect(sent.map((s) => s.on)).to.deep.equal(['primary', 'primary']);
    });

    it('runs on the connection the page read when the round robin moves on', async () => {
      const after = await firstCursor();
      const router = container.get(ReplicaRouter)!;
      router.register(primary, [replica, primary]);
      try {
        for (let i = 0; i < 2; i++) {
          const sent = await refusedPage(() => RoutedItem.select().paginate({ orderBy, limit: 1, after }));
          expect(sent.map((s) => s.on)).to.deep.equal([sent[0].on, sent[0].on]);
        }
      } finally {
        router.register(primary, [replica]);
      }
    });

    it('sees the rows written in the transaction the page runs in', async () => {
      await primary.transaction(async () => {
        await primary.insert().into('routed_item').values({ Id: 4, Name: 'written' });
        const after = (await RoutedItem.select().paginate({ orderBy, limit: 3 })).next ?? undefined;
        const sent = await refusedPage(() => RoutedItem.select().paginate({ orderBy, limit: 1, after }));

        expect(sent.map((s) => s.on)).to.deep.equal(['primary', 'primary']);
        expect(await sent[1].rows).to.deep.equal([{ Id: 4 }]);
      });
    });

    it('leaves the primary rows of an onPrimary() walk and stream to the page itself', async () => {
      const walked: number[] = [];
      let after: string | undefined;
      do {
        const page = await RoutedItem.select().onPrimary().paginate({ orderBy, limit: 1, after });
        walked.push(...page.items.map((i) => i.Id));
        after = page.next ?? undefined;
      } while (after !== undefined);

      const streamed: number[] = [];
      for await (const item of RoutedItem.select().onPrimary().order('Id').stream({ batchSize: 1 })) {
        streamed.push(item.Id);
      }

      expect(walked).to.deep.equal([1, 2, 3]);
      expect(streamed).to.deep.equal([1, 2, 3]);
    });
  });

  function loseReplica() {
    return sinon.stub(replica, 'execute').callsFake(() => connectionLost(replica));
  }

  async function expectNotMoved(message: string): Promise<void> {
    const onPrimary = sinon.spy(primary, 'execute');
    try {
      let error: unknown;
      await readName().catch((err: unknown) => (error = err));

      expect(error).to.have.property('message', message);
      expect(onPrimary.callCount).to.eq(0);
    } finally {
      onPrimary.restore();
    }
  }

  it('reads the primary when the driver gave the replica up under a select', async () => {
    const lost = loseReplica();
    try {
      expect(await readName()).to.eq('primary');
      expect(lost.callCount).to.eq(1);
    } finally {
      lost.restore();
      setReplicaState(ConnectionState.Connected);
    }
  });

  it('reads another healthy replica, not the primary, when the driver gave one replica up', async () => {
    const other = await container.resolve<OrmDriver>('orm-driver-sqlite', [{ ...primary.Options, Name: 'routed:other', Filename: OTHER_REPLICA_FILE, Replicas: undefined, Migration: undefined, DefaultConnection: false }]);
    await other.connect();
    await other.schema().createTable('routed_item', (t) => {
      t.int('Id').primaryKey();
      t.string('Name');
    });
    await other.insert().into('routed_item').values({ Id: 1, Name: 'other' });

    const router = container.get(ReplicaRouter)!;
    // the round robin turn carries over from earlier tests, so the first pick is set to the replica that gets lost
    const pick = sinon.stub(router, 'pick').callThrough();
    pick.onFirstCall().returns(replica);
    const lost = loseReplica();
    router.register(primary, [replica, other]);
    try {
      expect(await readName()).to.eq('other');
      expect(lost.callCount).to.eq(1);
    } finally {
      pick.restore();
      lost.restore();
      router.register(primary, [replica]);
      setReplicaState(ConnectionState.Connected);
      await other.disconnect();
    }
  });

  it('does not move a select off the primary its driver gave up on', async () => {
    const lostPrimary = sinon.stub(primary, 'execute').callsFake(() => connectionLost(primary));
    const onReplica = sinon.spy(replica, 'execute');
    try {
      let error: unknown;
      await RoutedItem.where({ Id: 1 }).onPrimary().firstOrFail().catch((err: unknown) => (error = err));
      expect(error).to.have.property('message', 'connection lost');
      expect(onReplica.callCount).to.eq(0);
    } finally {
      lostPrimary.restore();
      onReplica.restore();
      setStateOf(primary, ConnectionState.Connected);
    }
  });

  it('moves a relation load whose replica was lost after it read the owner', async () => {
    // not onFirstCall().callThrough(): sinon ignores callThrough on a call behaviour once the stub has a default fake
    const execute = replica.execute.bind(replica);
    const lost = loseReplica();
    lost.onFirstCall().callsFake(execute);
    try {
      const item = await RoutedItem.where({ Id: 1 }).populate('Notes').firstOrFail();

      expect(item.Name).to.eq('replica');
      expect(item.Notes.map((n) => n.Body)).to.deep.equal(['primary']);
    } finally {
      lost.restore();
      setReplicaState(ConnectionState.Connected);
    }
  });

  it('does not run a statement again that the replica refused', async () => {
    const refused = sinon.stub(replica, 'execute').rejects(new Error('no such column: Nope'));
    try {
      await expectNotMoved('no such column: Nope');
    } finally {
      refused.restore();
    }
  });

  it('does not run a refused statement again on a degraded replica', async () => {
    const refused = sinon.stub(replica, 'execute').callsFake(() => {
      setReplicaState(ConnectionState.Degraded);
      return Promise.reject(new Error('no such column: Nope'));
    });
    try {
      await expectNotMoved('no such column: Nope');
    } finally {
      refused.restore();
      setReplicaState(ConnectionState.Connected);
    }
  });

  it('does not move off a replica whose driver did not give it up', async () => {
    // a driver that neither retries nor marks the replica (mssql, sqlite): the error surfaces as it does today
    const failing = sinon.stub(replica, 'execute').rejects(Object.assign(new Error('connection lost'), { code: 'ECONNRESET' }));
    try {
      await expectNotMoved('connection lost');
    } finally {
      failing.restore();
    }
  });

  it('fails a stream whose connection dies instead of moving it', async () => {
    // the routed files are not in WAL mode, so the stream pages by keyset and every page is an execute()
    const dead = loseReplica();
    try {
      let error: unknown;
      const names: string[] = [];
      try {
        for await (const item of RoutedItem.select().order('Id').stream()) {
          names.push(item.Name);
        }
      } catch (err) {
        error = err;
      }

      expect(names).to.deep.equal([]);
      expect(error).to.have.property('message', 'connection lost');
    } finally {
      dead.restore();
      setReplicaState(ConnectionState.Connected);
    }
  });
});

/** sqlite holds a native cursor only on a WAL file it has read handles for; replicas inherit `Pool`. */
class RoutedCursorConf extends RoutedConf {
  public async resolve(): Promise<void> {
    await super.resolve();
    const connections = (this.Config as { db: { Connections: Array<Record<string, unknown>> } }).db.Connections;
    Object.assign(connections.find((c) => c.Name === 'routed')!, { Pool: { Max: 3 } });
  }
}

/** WAL is a property of the file, which the driver only reads. */
async function createWalFile(filename: string): Promise<void> {
  const file = new sqlite3.Database(filename);
  await new Promise<void>((resolve, reject) => file.exec('PRAGMA journal_mode=WAL', (err) => (err ? reject(err) : resolve())));
  await new Promise<void>((resolve) => file.close(() => resolve()));
}

describe('read replicas on sqlite with a native stream cursor', function () {
  this.timeout(30000);

  let container: IContainer;
  let orm: Orm;
  let primary: OrmDriver;
  let replica: OrmDriver;

  before(async () => {
    removeFiles();
    await createWalFile(PRIMARY_FILE);
    await createWalFile(REPLICA_FILE);
    DI.clearCache();
    container = DI.child({ isolateSingletons: true });
    container.register(RoutedCursorConf).as(Configuration);
    container.register(StatefulSqliteDriver).as('orm-driver-sqlite');

    orm = await container.resolve(Orm);
    primary = orm.Connections.get('routed')!;
    replica = orm.Replicas.get('routed')![0];

    for (const [driver, name] of [
      [primary, 'primary'],
      [replica, 'replica'],
    ] as Array<[OrmDriver, string]>) {
      await driver.schema().createTable('routed_item', (t) => {
        t.int('Id').primaryKey();
        t.string('Name');
      });
      await driver.schema().createTable('routed_note', (t) => {
        t.int('Id').primaryKey();
        t.int('item_id');
        t.string('Body');
      });
      for (const id of [1, 2]) {
        await driver.insert().into('routed_item').values({ Id: id, Name: name });
        await driver.insert().into('routed_note').values({ Id: id, item_id: id, Body: name });
      }
    }
    await orm.reloadTableInfo();
  });

  after(async () => {
    await orm?.dispose();
    container.unregister(RoutedCursorConf);
    container.clearCache();
    DI.clearCache();
    removeFiles();
  });

  it('loads the relations of every cursor batch from the stream connection', async () => {
    expect(await primary.canStreamNatively()).to.eq(true);
    expect(await replica.canStreamNatively()).to.eq(true);

    const router = container.get(ReplicaRouter)!;
    router.register(primary, [replica, primary]);
    try {
      const mismatched: number[] = [];
      let read = 0;
      for await (const item of RoutedItem.select().order('Id').populate('Notes').stream({ batchSize: 1 })) {
        read++;
        if (item.Notes.map((n) => n.Body).join() !== item.Name) {
          mismatched.push(item.Id);
        }
      }

      expect(read).to.eq(2);
      expect(mismatched).to.deep.equal([]);
    } finally {
      router.register(primary, [replica]);
    }
  });

  it('moves the relation loads of a cursor batch off a replica lost after the cursor read it', async () => {
    expect(await replica.canStreamNatively()).to.eq(true);

    const lost = sinon.stub(replica, 'execute').callsFake(() => connectionLost(replica));
    try {
      const items: RoutedItem[] = [];
      for await (const item of RoutedItem.select().order('Id').populate('Notes').stream()) {
        items.push(item);
      }

      expect(items.map((i) => i.Name)).to.deep.equal(['replica', 'replica']);
      expect(items.flatMap((i) => i.Notes.map((n) => n.Body))).to.deep.equal(['primary', 'primary']);
      expect(lost.callCount).to.eq(1);
    } finally {
      lost.restore();
      setStateOf(replica, ConnectionState.Connected);
    }
  });

  it('fails a cursor stream whose connection dies instead of moving it', async () => {
    expect(await replica.canStreamNatively()).to.eq(true);

    const dead = sinon.stub(replica, 'executeStream').callsFake(async function* () {
      yield* [];
      await connectionLost(replica);
    });
    const onPrimary = sinon.spy(primary, 'executeStream');
    try {
      let error: unknown;
      const names: string[] = [];
      try {
        for await (const item of RoutedItem.select().order('Id').stream()) {
          names.push(item.Name);
        }
      } catch (err) {
        error = err;
      }

      expect(names).to.deep.equal([]);
      expect(error).to.have.property('message', 'connection lost');
      expect(dead.callCount).to.eq(1);
      expect(onPrimary.callCount).to.eq(0);
    } finally {
      dead.restore();
      onPrimary.restore();
      setStateOf(replica, ConnectionState.Connected);
    }
  });
});

class MixedDriverConf extends FrameworkConfiguration {
  public async resolve(): Promise<void> {
    await super.resolve();
    _.mergeWith(
      this.Config,
      {
        logger: { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'error', target: 'Empty' }] },
        db: {
          StrictTableCheck: false,
          Connections: [{ Driver: 'orm-driver-sqlite', Name: 'mixed', Filename: ':memory:', Replicas: [{ Driver: 'orm-driver-postgres' }] }],
        },
      },
      mergeArrays,
    );
  }
}

describe('read replicas of another driver', () => {
  it('refuses a replica whose driver is not its primary’s, before any connection opens', async () => {
    DI.clearCache();
    const container = DI.child({ isolateSingletons: true });
    container.register(MixedDriverConf).as(Configuration);
    container.register(SqliteOrmDriver).as('orm-driver-sqlite');
    try {
      let error: unknown;
      await Promise.resolve(container.resolve(Orm)).catch((err: unknown) => (error = err));

      expect(error).to.be.instanceOf(Error);
      expect((error as Error).message).to.contain('replica 0 of connection mixed');
    } finally {
      container.clearCache();
      DI.clearCache();
    }
  });
});
