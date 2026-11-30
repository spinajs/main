import { expect } from 'chai';
import 'mocha';
import sinon from 'sinon';
import { InternalLogger } from '@spinajs/internal-logger';
import { DI } from '@spinajs/di';
import { Orm } from '@spinajs/orm';
import type { OrmDriver } from '@spinajs/orm';
import { testHost } from '@spinajs/authz-testing';

import { ConfiguratioDbSource, DbConfig, SHARED_SCOPE } from '../src/index.js';
import type { IConfiguratioDbSourceConfig } from '../src/index.js';
import { asSystem } from '../src/system.js';
import { bootDb } from './support/db.js';
import type { DbHandle } from './support/db.js';
import { scopeMigrationCases } from './support/scope-migration.js';

class EntriesOf extends ConfiguratioDbSource {
  public async read(driver: OrmDriver): Promise<Record<string, unknown>> {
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

  it('the watch poll keeps the shared value when a branch row has the same slug', async () => {
    await db.seed([{ path: 'branch.title', value: 'shared' }]);
    // A scope that sorts after 'shared': sqlite answers the rows in (Slug, Scope) index order, the shared one last otherwise.
    await asSystem(() => DbConfig.insert(row('branch.title', 'eu', 'zone:eu')));

    await db.poll();

    expect(db.value('branch.title')).to.equal('shared');
  });

  it('the watch poll applies a watched branch row with setBranch', async () => {
    await db.seed([{ path: 'branch.motto', value: 'shared' }]);
    await asSystem(() => DbConfig.insert(row('branch.motto', 'eu motto', 'region:eu')));
    const setBranch = sinon.stub(testHost.config(), 'setBranch').returns(true);

    await db.poll();

    expect(setBranch.calledOnceWith('region:eu', 'branch.motto', 'eu motto')).to.equal(true);
    expect(db.value('branch.motto')).to.equal('shared');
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
