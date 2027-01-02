import { expect } from 'chai';
import 'mocha';
import sinon from 'sinon';
import { InternalLogger } from '@spinajs/internal-logger';
import { DI } from '@spinajs/di';
import { Orm } from '@spinajs/orm';
import type { OrmDriver } from '@spinajs/orm';
import { testHost } from '@spinajs/authz-testing';

import { CONFIGURATION_DB_CHANGED_EVENT, ConfiguratioDbSource, DbConfig, DbConfigSourceBotstrapper, DbConfigValueConverter, SHARED_SCOPE } from '../src/index.js';
import type { IConfiguratioDbSourceConfig } from '../src/index.js';
import { asSystem, bootDb } from './support/db.js';
import type { DbHandle } from './support/db.js';
import { scopeMigrationCases } from './support/scope-migration.js';

class EntriesOf extends ConfiguratioDbSource {
  public async read(driver: OrmDriver): Promise<Record<string, unknown>> {
    this.Configuration = testHost.config();
    this.Connection = driver;
    this.Options = { connection: 'default', table: 'configuration' } satisfies IConfiguratioDbSourceConfig;
    return await this.LoadEntries();
  }
}

const row = (Slug: string, Value: string, Scope: string) => ({ Slug, Value, Scope, Group: 'test', Type: 'string' as const, Watch: true, Exposed: true });

describe('configuration rows of a branch', function () {
  this.timeout(20000);
  let db: DbHandle;

  before(async () => {
    await testHost.installHost();
    db = await bootDb((path, value) => testHost.config().set([...path], value));
  });

  after(async () => {
    await db?.dispose();
    testHost.config().reset();
    await testHost.uninstallHost();
  });

  beforeEach(async () => {
    await asSystem(() => DbConfig.destroy().where('Id', '>', 0));
  });

  afterEach(() => sinon.restore());

  const loadEntries = async () => (await DI.resolve(EntriesOf)).read(DI.get(Orm)!.Connections.get('sqlite')!);

  it('keeps one row per slug and scope', async () => {
    await asSystem(() => DbConfig.insert(row('branch.from', 'shared@app.test', SHARED_SCOPE)));
    await asSystem(() => DbConfig.insert(row('branch.from', 'eu@app.test', 'region:eu')));

    let refused: unknown;
    try {
      await asSystem(() => DbConfig.insert(row('branch.from', 'again@app.test', 'region:eu')));
    } catch (err) {
      refused = err;
    }
    expect(refused).to.be.instanceOf(Error);
  });

  it('a row inserted without Scope is shared and can be updated through the model', async () => {
    await asSystem(() => DbConfig.insert({ Slug: 'branch.plain', Value: 'a', Group: 'test', Type: 'string', Watch: false, Exposed: true }));
    const stored = await asSystem(() => DbConfig.where('Slug', 'branch.plain').first());
    if (!stored) throw new Error('the row was not stored');
    expect(stored.Scope).to.equal(SHARED_SCOPE);

    stored.Value = 'b';
    await asSystem(() => stored.update());
    expect((await asSystem(() => DbConfig.where('Slug', 'branch.plain').first()))?.Value).to.equal('b');
  });

  it('gives the rows of a branch under $branches and the shared rows as the tree', async () => {
    await asSystem(() => DbConfig.insert(row('branch.from', 'shared@app.test', SHARED_SCOPE)));
    await asSystem(() => DbConfig.insert(row('branch.from', 'eu@app.test', 'region:eu')));
    await asSystem(() => DbConfig.insert(row('branch.only', 'acme', 'tenant:acme')));

    expect(await loadEntries()).to.deep.equal({
      branch: { from: 'shared@app.test' },
      $branches: { 'region:eu': { branch: { from: 'eu@app.test' } }, 'tenant:acme': { branch: { only: 'acme' } } },
    });
  });

  // MySQL compares Scope without case: REGION:EU would answer region:eu there, Shared would pass as shared.
  it('drops, with a warning naming the scope and the slug, a row whose scope is neither shared nor a lower-case branch name', async () => {
    for (const scope of ['REGION:EU', 'Shared', 'region', 'region:']) await asSystem(() => DbConfig.insert(row('branch.odd', scope, scope)));
    const warn = sinon.stub(InternalLogger, 'warn');

    expect(await loadEntries()).to.deep.equal({});
    const named = warn.getCalls().map((c) => c.args[0] as { scope?: unknown; slug?: unknown }).filter((d) => d.slug === 'branch.odd').map((d) => d.scope);
    expect(named).to.include.members(['REGION:EU', 'Shared', 'region', 'region:']);
  });

  it('drops, with a warning naming the slug and the scope, a row whose slug starts with $branches', async () => {
    await asSystem(() => DbConfig.insert(row('branch.from', 'shared@app.test', SHARED_SCOPE)));
    await asSystem(() => DbConfig.insert(row('branch.from', 'eu@app.test', 'region:eu')));
    // Inserted after the good rows, so a reserved row that got through would overwrite their values.
    const reserved = ['$branches.bad', '$branches', '$branches.region:eu.branch.from'];
    for (const slug of reserved) await asSystem(() => DbConfig.insert(row(slug, 'injected', SHARED_SCOPE)));
    const warn = sinon.stub(InternalLogger, 'warn');

    expect(await loadEntries()).to.deep.equal({ branch: { from: 'shared@app.test' }, $branches: { 'region:eu': { branch: { from: 'eu@app.test' } } } });
    const named = warn.getCalls().map((c) => c.args[0] as { scope?: unknown; slug?: unknown }).filter((d) => d.scope === SHARED_SCOPE).map((d) => d.slug);
    expect(named).to.include.members(reserved);
  });

  it('the watch poll keeps the shared value when a branch row has the same slug', async () => {
    await db.seed([{ path: 'branch.title', value: 'shared' }]);
    // A scope that sorts after 'shared': sqlite answers the rows in (Slug, Scope) index order, the shared one last otherwise.
    await asSystem(() => DbConfig.insert(row('branch.title', 'eu', 'zone:eu')));
    const set = sinon.spy(testHost.config(), 'set');

    await db.poll();

    expect(db.value('branch.title')).to.equal('shared');
    expect(set.getCalls().filter((c) => c.args[1] === 'eu')).to.have.lengthOf(0);
  });

  it('the option sync reads and rewrites the shared row of a slug that a branch row shares', async () => {
    // Inserted first and sorting first, so a read that ignores the scope answers the branch row.
    await asSystem(() => DbConfig.insert({ ...row('branch.synced', 'eu', 'region:eu'), Label: 'eu label' }));
    await asSystem(() => DbConfig.insert({ ...row('branch.synced', 'stored', SHARED_SCOPE), Label: 'old label' }));
    const bootstrapper = new DbConfigSourceBotstrapper();
    const internals = bootstrapper as unknown as { Converter: DbConfigValueConverter; syncConfigOption(v: { path: string; options: Record<string, unknown> }): Promise<void> };
    internals.Converter = await DI.resolve(DbConfigValueConverter);

    await internals.syncConfigOption({ path: 'branch.synced', options: { expose: true, defaultValue: 'default', exposeOptions: { type: 'string', group: 'test', label: 'new label', watch: true } } });

    expect(db.value('branch.synced')).to.equal('stored');
    const labels = await asSystem(() => DbConfig.where('Slug', 'branch.synced'));
    expect(labels.map((r) => `${r.Scope} ${r.Label}`).sort()).to.deep.equal(['region:eu eu label', 'shared new label']);
  });

  it('a refused branch row does not hold back the shared row of the same slug and value', async () => {
    await db.seed([{ path: 'branch.both', value: 'shared' }]);
    await asSystem(() => DbConfig.insert(row('branch.both', 'same', 'region:eu')));
    const shared = await asSystem(() => DbConfig.where('Slug', 'branch.both').where('Scope', SHARED_SCOPE).first());
    if (!shared) throw new Error('the shared row was not stored');
    shared.Exposed = false;
    await asSystem(() => shared.update());

    // The configuration keeps no branches, so the branch row is refused with the value 'same'.
    await db.poll();
    shared.Exposed = true;
    shared.Value = 'same';
    await asSystem(() => shared.update());
    await db.poll();

    expect(db.value('branch.both')).to.equal('same');
  });

  it('the watch poll warns once about a watched row it ignores', async () => {
    await db.seed([{ path: 'branch.noisy', value: 'shared' }]);
    await asSystem(() => DbConfig.insert(row('branch.noisy', 'eu', 'REGION:EU')));
    const warn = sinon.stub(InternalLogger, 'warn');

    await db.poll();
    await db.poll();

    expect(warn.getCalls().filter((c) => (c.args[0] as { slug?: string }).slug === 'branch.noisy')).to.have.lengthOf(1);
  });

  it('the watch poll applies a watched branch row with setBranch', async () => {
    await db.seed([{ path: 'branch.motto', value: 'shared' }]);
    await asSystem(() => DbConfig.insert(row('branch.motto', 'eu motto', 'region:eu')));
    const setBranch = sinon.stub(testHost.config(), 'setBranch').returns(true);
    const changed = sinon.spy();
    DI.on(CONFIGURATION_DB_CHANGED_EVENT, changed);

    try {
      await db.poll();
    } finally {
      DI.off(CONFIGURATION_DB_CHANGED_EVENT, changed);
    }

    expect(setBranch.calledOnceWith('region:eu', 'branch.motto', 'eu motto')).to.equal(true);
    expect(db.value('branch.motto')).to.equal('shared');
    // only the shared row raises it: an emit from the branch path fails here whatever it passes as the next value
    expect(changed.getCalls().map((c): unknown[] => [c.args[0], c.args[2]]), 'a branch row raises no change event').to.deep.equal([['branch.motto', 'shared']]);
  });

  it('logs once, and applies nothing, when the configuration keeps no branches', async () => {
    await db.seed([{ path: 'branch.flag', value: 'shared' }]);
    await asSystem(() => DbConfig.insert(row('branch.flag', 'eu', 'region:eu')));
    const error = sinon.stub(InternalLogger, 'error');

    await db.poll();
    await db.poll();

    expect(error.getCalls().filter((c) => (c.args[0] as { slug?: string }).slug === 'branch.flag')).to.have.lengthOf(1);
  });

  scopeMigrationCases(async () => DI.get(Orm)!.Connections.get('sqlite')!);
});
