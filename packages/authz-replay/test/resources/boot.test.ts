import 'mocha';
import { expect } from 'chai';
import '@spinajs/log';
import '@spinajs/orm-sqlite';
import { AuthzContributor } from '@spinajs/authz';
import { DI } from '@spinajs/di';
import { QueryMiddleware, resolveMigrationTool } from '@spinajs/orm';
import type { Orm } from '@spinajs/orm';
import { migrateTestDatabase } from '@spinajs/orm/testing';
import { HistoryConfigError, HistoryCoverage, historyOf } from '@spinajs/orm-history';
import { useTestApp } from '@spinajs/testing';

import { ResourceHistoryContributor } from '../../src/index.js';
import { LateResourceRegistration, ResourceStreams } from '../../src/resources/streams.js';
import { TEST_CONFIG, driverOf } from '../support/db.js';
import { Bytes, Clash, Note, Quiet, Report, asSystem } from '../support/resources.js';

describe('ResourceHistoryContributor', function () {
  this.timeout(60_000);
  const app = useTestApp(() => ({ config: TEST_CONFIG }));
  let orm: Orm;

  // Resolving the Orm registers the resource models; no test here boots an authz domain unless it says so.
  beforeEach(async () => {
    ({ orm } = await migrateTestDatabase(app().container));
  });

  afterEach(() => DI.uncache(ResourceStreams));

  async function stateEvents(entity: string): Promise<unknown> {
    return driverOf(orm, 'authz').select().from('authz_state_history').where('subject_type', entity);
  }

  const since = (table: string): Promise<Date | undefined> => DI.resolve(HistoryCoverage).since('authz-state', 'sqlite', table);

  it('is a domain boot hook, and a query middleware', () => {
    // getRegisteredTypes answers null for a token nothing is registered under, and chai's include passes on null.
    expect(DI.getRegisteredTypes(AuthzContributor) ?? []).to.include(ResourceHistoryContributor);
    expect(DI.getRegisteredTypes(QueryMiddleware) ?? []).to.include(LateResourceRegistration);
  });

  it('records the relation columns of a resource from the moment the ORM is resolved; a domain boot of a migration tool records no coverage', async () => {
    await asSystem(async () => {
      await Report.insert({ id: 'r1', folder_id: 'f1', owner_id: 'u1' });
    });
    expect(await stateEvents('rpc_report')).to.have.length(1);
    const [entry] = await historyOf(Report).of('r1');
    expect(entry?.op).to.equal('insert');
    expect(entry?.after).to.include({ id: 'r1', folder_id: 'f1', owner_id: 'u1' });
    // This harness boots the Orm as a migration tool, which records no coverage; worker.test.ts boots an application.
    expect(await since('rpc_report')).to.equal(undefined);
    await new ResourceHistoryContributor().contribute('root');
    expect(await since('rpc_report')).to.equal(undefined);
    await DI.resolve(HistoryCoverage).record(DI.resolve(ResourceStreams).models());
    expect(await since('rpc_report')).to.be.instanceOf(Date);
  });

  it('leaves a model the app tracks on its own trail and registers none it refuses', async () => {
    await asSystem(async () => {
      await Note.insert({ id: 'n1', folder_id: 'f1', owner_id: 'u1' });
      await Quiet.insert({ id: 'q1', folder_id: 'f1' });
    });
    expect(await stateEvents('rpc_note')).to.have.length(0);
    expect((await historyOf(Note).of('n1')).map((e) => e.op)).to.deep.equal(['insert']);
    expect(await stateEvents('rpc_quiet')).to.have.length(0);
    expect(() => historyOf(Quiet)).to.throw(HistoryConfigError);
    expect(() => historyOf(Bytes)).to.throw(HistoryConfigError);
  });

  it('keeps its own registrations its own at a later boot, and finds the columns the app history leaves out', async () => {
    await new ResourceHistoryContributor().contribute('root');
    // A fresh plan, as in a later process: Report is tracked now, so only this package's own record says it is its own.
    DI.uncache(ResourceStreams);
    await new ResourceHistoryContributor().contribute('other');
    const streams = DI.resolve(ResourceStreams);
    expect(streams.ofTable('rpc_report')).to.deep.include({ own: true, unrecorded: [] });
    expect(streams.ofTable('rpc_note')).to.deep.include({ own: false, unrecorded: [{ relation: 'owner', column: 'owner_id', type: 'user' }] });
    expect(streams.ofModel(Quiet)).to.deep.include({ readable: false, reason: 'a model of quiet keeps its relation columns out of the changelog (changelog: false)' });
    expect(streams.ofModel(Bytes)).to.deep.include({ readable: false, reason: "the primary key id of Bytes (resource 'bytes') is stored as bytes by @Uuid(), which row history cannot key" });
  });

  // A tenant model outside a scope fails the same way: the column check passes, the select throws.
  it('boots when the probe of a model the app tracks cannot read its table', async () => {
    await driverOf(orm, 'authz').schema().dropTable('rpc_note');
    await new ResourceHistoryContributor().contribute('other');
    expect(DI.resolve(ResourceStreams).ofTable('rpc_note')).to.deep.include({ own: false, unrecorded: [{ relation: 'owner', column: 'owner_id', type: 'user' }] });
  });

  // A coverage row an earlier release wrote for a model that is now opted out.
  it('ends the coverage of a resource model it does not record', async () => {
    await driverOf(orm, 'sqlite').insert().into('history_coverage').values({ trail: 'authz-state', connection: 'sqlite', entity: 'rpc_quiet', since: new Date('2026-01-01T00:00:00.000Z'), columns: '{"recorded":["folder_id"],"skipped":[]}' });
    expect(await since('rpc_quiet')).to.be.instanceOf(Date);
    await new ResourceHistoryContributor().contribute('root');
    await DI.resolve(HistoryCoverage).record(DI.resolve(ResourceStreams).models());
    expect(await since('rpc_quiet')).to.equal(undefined);
  });

  // ClashTwin holds the entity rpc_clash for replay, so declaring Clash throws.
  it('refuses a model replay-orm will not register, and the domain boot still succeeds', async () => {
    await new ResourceHistoryContributor().contribute('root');
    expect(DI.resolve(ResourceStreams).ofModel(Clash)).to.deep.include({
      readable: false,
      reason: "Clash (resource 'clash') cannot be registered for replay: replay-orm: the entity rpc_clash is registered for ClashTwin already; one model per entity",
    });
  });
});

// A migration tool's process before its migration: the Orm has read no column of the tables it is about to create.
describe('ResourceHistoryContributor before the tables are migrated', function () {
  this.timeout(60_000);
  const app = useTestApp(() => ({ config: TEST_CONFIG }));

  afterEach(() => DI.uncache(ResourceStreams));

  it('leaves a model the app tracks unprobed until the Orm has read its table, then finds the one column its history leaves out', async () => {
    const migrator = await resolveMigrationTool(app().container);
    await new ResourceHistoryContributor().contribute('root');
    expect(DI.resolve(ResourceStreams).ofTable('rpc_note')).to.deep.include({ probed: false, unrecorded: [] });
    await migrator.migrate();
    await new ResourceHistoryContributor().contribute('root');
    expect(DI.resolve(ResourceStreams).ofTable('rpc_note')).to.deep.include({ probed: true, unrecorded: [{ relation: 'owner', column: 'owner_id', type: 'user' }] });
  });
});
