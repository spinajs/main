import 'mocha';
import { expect } from 'chai';
import '@spinajs/log';
import '@spinajs/orm-sqlite';
import { UnrecordedResourceWrite, reparent } from '@spinajs/authz-orm';
import { DI } from '@spinajs/di';
import type { Orm } from '@spinajs/orm';
import { migrateTestDatabase } from '@spinajs/orm/testing';
import { historyOf } from '@spinajs/orm-history';
import { useTestApp } from '@spinajs/testing';

// The trail migration and the registration of this process's resource models come with the index.
import '../../src/index.js';
import { ResourceStreams } from '../../src/resources/streams.js';
import { TEST_CONFIG, driverOf } from '../support/db.js';
import { Bytes, Clash, Note, Quiet, Report, asSystem } from '../support/resources.js';

async function rejection(write: PromiseLike<unknown>): Promise<unknown> {
  try {
    await write;
  } catch (err) {
    return err;
  }
  throw new Error('expected the write to be refused');
}

describe('authz.orm.requireHistory over the history this package registers', function () {
  this.timeout(60_000);
  const app = useTestApp(() => ({ config: TEST_CONFIG }));
  let orm: Orm;

  // Resolving the Orm registers the resource models (R-03c); no authz domain boots here.
  beforeEach(async () => {
    ({ orm } = await migrateTestDatabase(app().container));
    app().config.set(['authz', 'orm', 'requireHistory'], true);
  });

  afterEach(() => DI.uncache(ResourceStreams));

  it('lets through every write of a registered resource, and records each one that changes a relation column', async () => {
    await asSystem(async () => {
      await Report.insert({ id: 'r1', folder_id: 'f1', space_id: 's1', owner_id: 'u1' });
      await Report.update({ folder_id: 'f2', editor_id: 'g1', editor_type: 'group' }).where('id', 'r1');
      await Report.update({ user_id: 'u9' }).where('id', 'r1');
      expect(await reparent(Report, ['r1'], 'f3', 'folder_id')).to.equal(1);
    });
    expect((await historyOf(Report).of('r1')).map((e) => e.op)).to.deep.equal(['insert', 'update', 'update']);
  });

  // The support file tracks Clash in full mode and Note without owner_id. No migration creates rpc_clash, and the ORM
  // refuses a write of a table it found missing until it reads the table again.
  it("counts the application's own history only when it records every relation column, and lets an opted-out model through", async () => {
    const authz = driverOf(orm, 'authz');
    await authz.schema().createTable('rpc_clash', (t) => {
      t.text('id').primaryKey();
      t.text('folder_id');
    });
    await orm.reloadTableInfo({ models: [Clash] });
    await asSystem(async () => {
      await Quiet.insert({ id: 'q1', folder_id: 'f1' });
      await Clash.insert({ id: 'c1', folder_id: 'f1' });
    });
    expect((await historyOf(Clash).of('c1')).map((e) => e.op)).to.deep.equal(['insert']);

    // Raw SQL: a bare builder on rpc_note is refused under the key (R-03g2).
    await authz.schema().raw("INSERT INTO rpc_note (id, folder_id, owner_id) VALUES ('n1', 'f1', 'u1')", []);
    const gap = (phrase: string): string =>
      `authz-orm: ${phrase} of Note (resource 'note') is kept by a history observer that does not record owner_id, and authz.orm.requireHistory refuses it; make the model's history record every relation and type column, or opt the model out with @AccessResource('note', { changelog: false })`;
    const writes: [string, () => PromiseLike<unknown>][] = [
      ['an insert', () => Note.insert({ id: 'n2', folder_id: 'f1', owner_id: 'u1' })],
      ['an update', () => Note.update({ folder_id: 'f2' }).where('id', 'n1')],
      ['an update', () => Note.update({ owner_id: 'u2' }).where('id', 'n1')],
    ];
    for (const [phrase, write] of writes) {
      expect(
        await rejection(
          asSystem(async () => {
            await write();
          }),
        ),
        phrase,
      )
        .to.be.instanceOf(UnrecordedResourceWrite)
        .with.property('message', gap(phrase));
    }
    expect(await authz.select().from('rpc_note')).to.deep.equal([{ id: 'n1', folder_id: 'f1', owner_id: 'u1' }]);
    expect(await historyOf(Note).of('n1')).to.deep.equal([]);
  });

  // The table exists, so the ORM's own refusal of a missing table does not answer first.
  it('refuses a write of a resource the package could not register, before it reaches the database', async () => {
    const authz = driverOf(orm, 'authz');
    await authz.schema().createTable('rpc_bytes', (t) => {
      t.text('id').primaryKey();
      t.text('folder_id');
    });
    await orm.reloadTableInfo({ models: [Bytes] });
    const error = await rejection(
      asSystem(async () => {
        await Bytes.insert({ id: '6f1c2b0e-4d6a-4c55-9a51-3f7d2b8c9e10', folder_id: 'f1' });
      }),
    );
    expect(error)
      .to.be.instanceOf(UnrecordedResourceWrite)
      .with.property(
        'message',
        "authz-orm: an insert of Bytes (resource 'bytes') is not recorded by any history observer, and authz.orm.requireHistory refuses it; import @spinajs/authz-replay in this process so that it registers the model's history before the write, or opt the model out with @AccessResource('bytes', { changelog: false })",
      );
    expect(await authz.select().from('rpc_bytes')).to.deep.equal([]);
  });
});
