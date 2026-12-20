import 'mocha';
import { expect } from 'chai';
import '@spinajs/log';
import '@spinajs/orm-sqlite';
import { AuthzService } from '@spinajs/authz';
import { StoreUnreadable, TupleSourceGap } from '@spinajs/authz-ir';
import type { HistoricalTupleSource, ObjectRef, ReplayChange, TupleSubjectRef } from '@spinajs/authz-ir';
import { reparent } from '@spinajs/authz-orm';
import { DI } from '@spinajs/di';
import type { Orm } from '@spinajs/orm';
import { migrateTestDatabase } from '@spinajs/orm/testing';
import { HistoryCoverage } from '@spinajs/orm-history';
import { ReplayBudgetExceeded } from '@spinajs/replay';
import { useTestApp } from '@spinajs/testing';

import { ResourceColumnContributor, ResourceHistoryContributor, RowContributors } from '../../src/index.js';
import { ResourceStreams } from '../../src/resources/streams.js';
import { TEST_CONFIG, driverOf } from '../support/db.js';
import { Counter, Note, Report, Twin, TwinView, asSystem, collect, failure, instantBetween, sourceAt } from '../support/resources.js';

const read = (s: HistoricalTupleSource, type: string, id: string, relation: string): Promise<TupleSubjectRef[]> => collect(s.read({ type, id }, relation));
const reverse = (s: HistoricalTupleSource, subject: TupleSubjectRef, relation: string, type: string): Promise<ObjectRef[]> => collect(s.reverse(subject, relation, type));

// What the probe of the app's history of notes finds once the tables are loaded: only the owner is left out.
const NOTE_PROBED = { probed: true, unrecorded: [{ relation: 'owner', column: 'owner_id', type: 'user' }] };

describe('ResourceColumnContributor without a resolved ORM', function () {
  this.timeout(60_000);
  useTestApp(() => ({ config: TEST_CONFIG }));

  afterEach(() => DI.uncache(ResourceStreams));

  it('reads every resource type as a gap that names the missing ORM', async () => {
    const contributor = new ResourceColumnContributor();
    expect(await contributor.coverageGap('report')).to.equal('the relation columns of report are not registered for replay in this process: its ORM is not resolved');
    expect(await contributor.coverageGap(undefined)).to.equal(undefined);
    expect(contributor.layout.entities()).to.deep.equal([]);
  });
});

// What a CLI replay or a worker has: the ORM resolved and no authz domain booted.
describe('ResourceColumnContributor without a domain boot', function () {
  this.timeout(60_000);
  const app = useTestApp(() => ({ config: TEST_CONFIG }));

  afterEach(() => DI.uncache(ResourceStreams));

  it('rebuilds a column at T from the history recorded since the ORM was resolved', async () => {
    await migrateTestDatabase(app().container);
    // This harness boots the Orm as a migration tool, which records no coverage; an application's boot does.
    await DI.resolve(HistoryCoverage).record([Report]);
    await asSystem(async () => {
      await Report.insert({ id: 'r1', folder_id: 'f1', space_id: 's1' });
    });
    const T = await instantBetween();
    await asSystem(async () => {
      await Report.update({ folder_id: 'f2' }).where('id', 'r1');
    });
    const source = await sourceAt(new ResourceColumnContributor(), T, [Report]);
    expect(await read(source, 'report', 'r1', 'parent_folder_id')).to.deep.equal([{ type: 'folder', id: 'f1' }]);
    expect(source.reads.filter((r) => r.origin === 'gap')).to.deep.equal([]);
    expect(source.reads.some((r) => r.key === 'rpc_report/r1' && r.origin === 'history')).to.equal(true);
  });
});

describe('ResourceColumnContributor', function () {
  this.timeout(60_000);
  const app = useTestApp(() => ({ config: TEST_CONFIG }));
  let contributor: ResourceColumnContributor;
  let orm: Orm;

  beforeEach(async () => {
    ({ orm } = await migrateTestDatabase(app().container));
    // A migration tool's domain boot records no coverage: record what an application's boot would, Note included.
    await new ResourceHistoryContributor().contribute('root');
    await DI.resolve(HistoryCoverage).record(DI.resolve(ResourceStreams).models());
    contributor = new ResourceColumnContributor();
  });

  afterEach(() => DI.uncache(ResourceStreams));

  it('is the row part of the column kind, keyed by table and row', () => {
    // getRegisteredTypes answers null for a token nothing is registered under, and chai's include passes on null.
    expect(DI.getRegisteredTypes(RowContributors) ?? []).to.include(ResourceColumnContributor);
    const { layout } = contributor;
    expect(layout.entities()).to.have.members(['rpc_report', 'rpc_counter', 'rpc_note', 'rpc_ref']);
    expect([layout.keyOf('rpc_report', 'a/b'), layout.rowOf('rpc_report/a/b'), layout.rowOf('rpc_quiet/q1'), layout.rowOf('nothing')]).to.deep.equal(['rpc_report/a/b', { entity: 'rpc_report', id: 'a/b' }, undefined, undefined]);
    expect(layout.coverageOf('report')).to.deep.equal(['rpc_report']);
  });

  it('names why a type is not replayed, and serves no @Self column', async () => {
    expect(await contributor.coverageGap('report')).to.equal(undefined);
    expect(await contributor.coverageGap('quiet')).to.equal('a model of quiet keeps its relation columns out of the changelog (changelog: false)');
    expect(await contributor.coverageGap('bytes')).to.equal("the primary key id of Bytes (resource 'bytes') is stored as bytes by @Uuid(), which row history cannot key");
    expect(contributor.serves({ kind: 'column', model: 'Report', column: 'folder_id' })).to.equal(true);
    expect(contributor.serves({ kind: 'column', model: 'Quiet', column: 'folder_id' })).to.equal(true);
    expect(contributor.serves({ kind: 'column', model: 'Report', column: 'user_id' })).to.equal(false);
    expect(contributor.parts('report', 'parent', { kind: 'ancestor', via: 'orm' })).to.deep.equal(['parent_folder_id', 'parent_space_id']);
    // One @Parent column: an `ancestor via 'orm'` read (an IR compiled when counter had several) has no parts now.
    expect(contributor.parts('counter', 'parent', { kind: 'ancestor', via: 'orm' })).to.deep.equal([]);
    expect(contributor.parts('report', 'parent', { kind: 'column', model: 'Report', column: 'folder_id' })).to.equal(undefined);
  });

  it('refuses two models of one type on one table, each as a gap naming the shared table', async () => {
    expect(await contributor.coverageGap('twin')).to.equal('Twin shares the table rpc_twin with another @AccessResource model; replay reads one model per table');
    const streams = DI.resolve(ResourceStreams);
    expect(streams.ofModel(Twin)).to.deep.include({ readable: false, reason: 'Twin shares the table rpc_twin with another @AccessResource model; replay reads one model per table' });
    expect(streams.ofModel(TwinView)).to.deep.include({ readable: false, reason: 'TwinView shares the table rpc_twin with another @AccessResource model; replay reads one model per table' });
    expect(contributor.layout.entities()).to.not.include('rpc_twin');
  });

  it('rebuilds every relation column at T from row history, a reparent after T included, null and absent kept apart', async () => {
    await asSystem(async () => {
      await Report.insert({ id: 'r1', folder_id: 'f1', space_id: 's1', editor_id: 'g1', editor_type: 'group' });
      await Report.insert({ id: 'r2', folder_id: 'f2', space_id: 's1', owner_id: 'u1' });
      // s1 → null before T and back after it: a row without a target is an image, so the changes around it still link.
      await Report.update({ space_id: null }).where('id', 'r1');
    });
    const T = await instantBetween();
    await asSystem(async () => {
      await Report.update({ folder_id: 'f2', owner_id: 'u2', editor_id: null, editor_type: null }).where('id', 'r1');
      await Report.update({ space_id: 's1' }).where('id', 'r1');
      await reparent(Report, ['r2'], 'f1', 'folder_id');
      await Report.insert({ id: 'r3', folder_id: 'f1', owner_id: 'u1' });
    });
    const source = await sourceAt(contributor, T, [Report]);

    expect(await read(source, 'report', 'r1', 'parent_folder_id')).to.deep.equal([{ type: 'folder', id: 'f1' }]);
    expect(await read(source, 'report', 'r1', 'parent_space_id')).to.deep.equal([]);
    expect(await read(source, 'report', 'r2', 'parent')).to.deep.equal([
      { type: 'folder', id: 'f2' },
      { type: 'space', id: 's1' },
    ]);
    expect(await read(source, 'report', 'r1', 'owner')).to.deep.equal([]);
    expect(await read(source, 'report', 'r2', 'owner')).to.deep.equal([{ type: 'user', id: 'u1' }]);
    expect(await read(source, 'report', 'r1', 'editor')).to.deep.equal([{ type: 'group', id: 'g1' }]);
    expect(await read(source, 'report', 'r3', 'owner')).to.deep.equal([]);
    expect(await reverse(source, { type: 'user', id: 'u1' }, 'owner', 'report')).to.deep.equal([{ type: 'report', id: 'r2' }]);
    expect(await reverse(source, { type: 'folder', id: 'f2' }, 'parent_folder_id', 'report')).to.deep.equal([{ type: 'report', id: 'r2' }]);
    expect(source.reads.filter((r) => r.origin === 'gap')).to.deep.equal([]);
    expect(source.reads.some((r) => r.key === 'rpc_report/r2' && r.origin === 'history')).to.equal(true);
  });

  // The row's last recorded change touched the owner only; the folder was changed past the capture.
  it('reads a column changed past the history as a gap, whichever column the last recorded change of its row touched', async () => {
    await asSystem(async () => {
      await Report.insert({ id: 'r1', folder_id: 'f1', owner_id: 'u1' });
      await Report.update({ owner_id: 'u2' }).where('id', 'r1');
    });
    const T = await instantBetween();
    // A builder without a model is no statement of the write capture: nothing records this.
    await driverOf(orm, 'authz').update().in('rpc_report').update({ folder_id: 'f9' }).where('id', 'r1');
    const source = await sourceAt(contributor, T, [Report]);
    expect(await failure(read(source, 'report', 'r1', 'parent_folder_id'))).to.be.instanceOf(TupleSourceGap);
    expect(source.reads.find((r) => r.key === 'rpc_report/r1')?.reason).to.match(/a write outside the changelog/);
    expect(await read(source, 'report', 'r1', 'owner')).to.deep.equal([{ type: 'user', id: 'u2' }]);
  });

  it('reads a row deleted past the history as a gap', async () => {
    await asSystem(async () => {
      await Report.insert({ id: 'r1', folder_id: 'f1' });
    });
    const T = await instantBetween();
    await driverOf(orm, 'authz').del().from('rpc_report').where('id', 'r1');
    const source = await sourceAt(contributor, T, [Report]);
    expect(await failure(read(source, 'report', 'r1', 'parent_folder_id'))).to.be.instanceOf(TupleSourceGap);
    expect(source.reads.find((r) => r.key === 'rpc_report/r1')?.reason).to.match(/a write outside the changelog/);
  });

  it('reads integer keys and ids', async () => {
    await asSystem(async () => {
      await Counter.insert({ id: 1, folder_id: 4 });
    });
    const T = await instantBetween();
    await asSystem(async () => {
      await Counter.update({ folder_id: 5 }).where('id', 1);
    });
    const source = await sourceAt(contributor, T, [Counter]);
    expect(await read(source, 'counter', '1', 'parent')).to.deep.equal([{ type: 'folder', id: '4' }]);
    expect(await reverse(source, { type: 'folder', id: '4' }, 'parent', 'counter')).to.deep.equal([{ type: 'counter', id: '1' }]);
    expect(source.reads.map((r) => r.key)).to.include('rpc_counter/1');
  });

  it('reads a resource the app tracks from its own trail, and a column that history leaves out as a gap', async () => {
    await asSystem(async () => {
      await Note.insert({ id: 'n1', folder_id: 'f1', owner_id: 'u1' });
    });
    const T = await instantBetween();
    await asSystem(async () => {
      await Note.update({ folder_id: 'f2' }).where('id', 'n1');
    });
    const source = await sourceAt(contributor, T, [Note]);
    expect(await read(source, 'note', 'n1', 'parent')).to.deep.equal([{ type: 'folder', id: 'f1' }]);
    expect(await failure(read(source, 'note', 'n1', 'owner'))).to.be.instanceOf(TupleSourceGap);
    expect(await failure(reverse(source, { type: 'user', id: 'u1' }, 'owner', 'note'))).to.be.instanceOf(TupleSourceGap);
    const reasons = source.reads.filter((r) => r.origin === 'gap').map((r) => r.reason);
    expect(reasons).to.include('column rpc_note/n1 cannot be decoded: owner_id of Note is not recorded by its history (excluded or masked)');
  });

  it('projects a deleted row onto each column, refuses an image without a declared column or without any, and decodes a @Uuid() column', () => {
    const row = { id: 'r9', folder_id: 'f1', space_id: null, owner_id: 'u1', editor_id: null, editor_type: null };
    const removed: ReplayChange = { seq: 9, at: new Date(), kind: 'column', op: 'remove', key: 'rpc_report/r9', payload: row, before: row, traceId: null };
    const folder = { kind: 'column', model: 'Report', column: 'folder_id' } as const;
    const image = { entity: 'rpc_report', column: 'folder_id', target: { type: 'folder', id: 'f1' } };
    expect(contributor.project(removed, folder)).to.deep.include({ op: 'remove', payload: image, before: image });
    // A row that held no target is an image too: the delete is a change of that column as well, and its subject is none.
    const noSpace = { entity: 'rpc_report', column: 'space_id', target: null };
    expect(contributor.project(removed, { kind: 'column', model: 'Report', column: 'space_id' })).to.deep.include({ op: 'remove', payload: noSpace, before: noSpace });
    expect(contributor.subjectAt(noSpace)).to.equal(undefined);
    // A change that leaves the column alone still states what the column held.
    const kept: ReplayChange = { ...removed, op: 'put' };
    expect(contributor.project(kept, folder)).to.deep.include({ op: 'put', payload: image, before: image });
    expect(contributor.edges(removed).map((e) => [e.relation, e.subject])).to.deep.equal([
      ['parent_folder_id', { type: 'folder', id: 'f1' }],
      ['owner', { type: 'user', id: 'u1' }],
    ]);
    expect(contributor.subjectAt(image)).to.deep.equal({ type: 'folder', id: 'f1' });

    const older = { id: 'r9', folder_id: 'f1' };
    expect(() => contributor.edges({ ...removed, payload: older, before: older })).to.throw(StoreUnreadable, 'rpc_report/r9: space_id is not recorded');
    const forgotten: ReplayChange = { ...removed, payload: null, before: null };
    expect(() => contributor.edges(forgotten)).to.throw(StoreUnreadable, /holds no row image/);
    expect(() => contributor.subjectAt(contributor.project(forgotten, folder)?.payload)).to.throw(StoreUnreadable, /holds no row image/);

    const uuid = '00000000-0000-4000-8000-000000000007';
    const bytes = { $bytes: Buffer.from(uuid.replace(/-/g, ''), 'hex').toString('base64') };
    const put: ReplayChange = { seq: 1, at: new Date(), kind: 'column', op: 'put', key: 'rpc_ref/x1', payload: { id: 'x1', folder_id: bytes }, before: { id: 'x1', folder_id: null }, traceId: null };
    expect(contributor.edges(put)).to.deep.equal([{ key: 'rpc_ref/x1', object: { type: 'ref', id: 'x1' }, relation: 'parent', subject: { type: 'folder', id: uuid } }]);
  });
});

describe('ResourceColumnContributor with a small key budget', function () {
  this.timeout(60_000);
  const app = useTestApp(() => ({ config: { ...TEST_CONFIG, replay: { domains: { authz: { maxKeys: 2 } } } } }));

  afterEach(() => DI.uncache(ResourceStreams));

  // The select of the rows holding x is cut at the budget before the type is checked: the user's row is never selected.
  it('refuses a reverse read whose rows pass the key budget, whatever type they hold', async () => {
    await migrateTestDatabase(app().container);
    await DI.resolve(HistoryCoverage).record([Report]);
    await asSystem(async () => {
      for (const id of ['r1', 'r2', 'r3']) await Report.insert({ id, editor_id: 'x', editor_type: 'group' });
      await Report.insert({ id: 'r4', editor_id: 'x', editor_type: 'user' });
    });
    const source = await sourceAt(new ResourceColumnContributor(), await instantBetween(), [Report], 2);
    expect(await failure(reverse(source, { type: 'user', id: 'x' }, 'editor', 'report'))).to.be.instanceOf(ReplayBudgetExceeded);
  });
});

// migrateTestDatabase boots through resolveMigrationTool, as spinajs authz:replay does. No test here makes a model a
// resource, which would last for every later file of this mocha process.
describe('ResourceColumnContributor in a process that only reads for a replay', function () {
  this.timeout(60_000);
  const app = useTestApp(() => ({ config: TEST_CONFIG }));

  afterEach(() => DI.uncache(ResourceStreams));

  const since = (table: string, trail = 'authz-state'): Promise<Date | undefined> => DI.resolve(HistoryCoverage).since(trail, 'sqlite', table);

  it('writes no coverage row for a resource it plans at a read or at a domain boot, and reads its table as a gap', async () => {
    const { orm } = await migrateTestDatabase(app().container);
    // The listener planned every model at the resolve; a fresh plan leaves the first sync of each to the read.
    DI.uncache(ResourceStreams);
    // A builder without a model is no write of the capture: nothing plans Report before the read.
    await driverOf(orm, 'authz').insert().into('rpc_report').values({ id: 'r1', folder_id: 'f1' });
    expect(DI.resolve(ResourceStreams).knows(Report)).to.equal(false);
    expect(await since('rpc_report')).to.equal(undefined);
    const first = await sourceAt(new ResourceColumnContributor(), await instantBetween(), [Report]);
    expect(await failure(read(first, 'report', 'r1', 'parent_folder_id'))).to.be.instanceOf(TupleSourceGap);
    expect(first.reads.find((r) => r.key === 'column:report')?.reason).to.equal('the column history starts nowhere (not covered)');
    expect(DI.resolve(ResourceStreams).knows(Report)).to.equal(true);
    // The read settled with nothing to record, and its probe ran on loaded tables.
    expect(DI.resolve(ResourceStreams).ofTable('rpc_note')).to.deep.include(NOTE_PROBED);
    expect(await since('rpc_report')).to.equal(undefined);
    await new ResourceHistoryContributor().contribute('root');
    expect(await since('rpc_report')).to.equal(undefined);
    // A later replay: a row written by the first read or by the boot would cover this instant and answer f1 from the current row.
    const second = await sourceAt(new ResourceColumnContributor(), await instantBetween(), [Report]);
    expect(await failure(read(second, 'report', 'r1', 'parent_folder_id'))).to.be.instanceOf(TupleSourceGap);
    expect(second.reads.filter((r) => r.origin !== 'gap')).to.deep.equal([]);
    expect(await since('rpc_report')).to.equal(undefined);
  });

  // What configuration-db-source does in a process without an HTTP server once @spinajs/configuration-http guards its
  // table, a migration tool's process included.
  it('writes no coverage row when the root authz domain boots in that process', async () => {
    const { orm } = await migrateTestDatabase(app().container);
    await driverOf(orm, 'authz').insert().into('rpc_report').values({ id: 'r1', folder_id: 'f1' });
    const streams = DI.resolve(ResourceStreams);
    expect(streams.ofTable('rpc_note')).to.deep.include({ probed: false });
    await DI.resolve(AuthzService);
    // The boot asked ResourceHistoryContributor: it probed the model the app tracks.
    expect(streams.ofTable('rpc_note')).to.deep.include(NOTE_PROBED);
    for (const table of ['rpc_report', 'rpc_counter', 'rpc_ref']) expect(await since(table), table).to.equal(undefined);
    expect(await since('rpc_note', 'history')).to.equal(undefined);
    const source = await sourceAt(new ResourceColumnContributor(), await instantBetween(), [Report]);
    expect(await failure(read(source, 'report', 'r1', 'parent_folder_id'))).to.be.instanceOf(TupleSourceGap);
    expect(source.reads.filter((r) => r.origin !== 'gap')).to.deep.equal([]);
  });
});
