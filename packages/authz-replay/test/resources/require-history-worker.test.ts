import 'mocha';
import { expect } from 'chai';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import '@spinajs/log';
import '@spinajs/orm-sqlite';
import { migrateTestDatabase } from '@spinajs/orm/testing';
import { historyOf } from '@spinajs/orm-history';
import { useTestApp } from '@spinajs/testing';

// The trail migration and the registration of this process's resource models come with the index.
import '../../src/index.js';
import { driverOf } from '../support/db.js';
import { Report, asSystem, fileConfig } from '../support/resources.js';

const PKG_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

const WORKER = `
  const { DI } = await import('@spinajs/di');
  const { Configuration, FrameworkConfiguration } = await import('@spinajs/configuration');
  await import('@spinajs/log');
  const { Connection, Model, ModelBase, Orm, Primary, WriteObserver } = await import('@spinajs/orm');
  const { SqliteOrmDriver } = await import('@spinajs/orm-sqlite');
  const { AUTHZ_CONNECTION, AuthzDomains } = await import('@spinajs/authz');
  const { AccessResource, Parent, UnrecordedResourceWrite, registerAccessResource } = await import('@spinajs/authz-orm');
  class WorkerConfiguration extends FrameworkConfiguration {
    constructor() { super(); this.Env = 'development'; }
    loadSources() { this.Sources = []; }
    onLoad() { return JSON.parse(process.env.RH_WORKER_CONFIG); }
  }
  DI.register(WorkerConfiguration).as(Configuration);
  DI.register(SqliteOrmDriver).as('orm-driver-sqlite');
  await DI.resolve(Configuration);
  const withHistory = process.env.RH_HISTORY === '1';
  if (withHistory) await import('./lib/index.js');
  class Doc extends ModelBase {}
  Primary({ generated: 'assigned' })(Doc.prototype, 'id');
  Parent('folder')(Doc.prototype, 'folder_id');
  AccessResource('report')(Doc);
  Model('rpc_report')(Doc);
  Connection(AUTHZ_CONNECTION)(Doc);
  class Late extends ModelBase {}
  Primary({ generated: 'assigned' })(Late.prototype, 'id');
  Model('rpc_late')(Late);
  Connection(AUTHZ_CONNECTION)(Late);
  const orm = await DI.resolve(Orm);
  const outcome = async (write) => {
    try { await write(); return 'ran'; } catch (e) { return e instanceof UnrecordedResourceWrite ? 'refused' : String(e); }
  };
  const update = await outcome(() => Doc.update({ folder_id: 'f2' }).where('id', 'r1'));
  const bare = await outcome(() => orm.Connections.get('sqlite').insert().into('rpc_report').values({ id: 'r2', folder_id: 'f1' }));
  // What a module imported after the boot does (a subpath that registers a job model, for one).
  registerAccessResource(Late, 'late', { parents: [{ column: 'folder_id', type: 'folder' }] });
  const late = await outcome(() => Late.insert({ id: 'l1', folder_id: 'f1' }));
  if (withHistory) {
    const { ResourceStreams } = await import('./lib/resources/streams.js');
    await DI.resolve(ResourceStreams).settled();
  }
  const keepsHistory = DI.resolve(Array.ofType(WriteObserver)).some((o) => o.keepsHistory === true);
  console.log(JSON.stringify({ domains: DI.get(AuthzDomains) !== undefined, keepsHistory, update, bare, late }));
  await orm.dispose();
  process.exit(0);
`;

describe('authz.orm.requireHistory in a worker process that boots no authz domain', function () {
  this.timeout(180_000);
  let dir = '';
  let file = '';
  // In a hook, not at collection: a --grep that skips this suite would leave the folder behind. Registered before
  // useTestApp's hooks, which read the file.
  before(() => {
    dir = mkdtempSync(join(tmpdir(), 'rh-worker-'));
    file = join(dir, 'worker.sqlite');
  });
  const app = useTestApp(() => ({ config: fileConfig(file) }));

  after(() => rmSync(dir, { recursive: true, force: true }));

  function worker(history: boolean): unknown {
    // Unconfigured, the ORM scans lib/migrations of the cwd, this package: the worker would load orm-history.
    const config = { ...fileConfig(file), system: { dirs: { migrations: [dir] } }, authz: { orm: { requireHistory: true } } };
    const env: NodeJS.ProcessEnv = { ...process.env, RH_WORKER_CONFIG: JSON.stringify(config), RH_HISTORY: history ? '1' : '0' };
    delete env.NODE_OPTIONS;
    // spawnSync blocks the event loop, so mocha's timeout cannot stop a worker that hangs: its own timeout does.
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', WORKER], { cwd: PKG_ROOT, encoding: 'utf8', env, timeout: 75_000, killSignal: 'SIGKILL' });
    expect(r.error, r.stderr).to.equal(undefined);
    expect(r.status, r.stderr).to.equal(0);
    const out = r.stdout.trim().split(/\r?\n/);
    return JSON.parse(out[out.length - 1]);
  }

  it('refuses its resource writes without this package and records them with it, a model made a resource later included', async () => {
    const { orm } = await migrateTestDatabase(app().container);
    await asSystem(async () => {
      await Report.insert({ id: 'r1', folder_id: 'f1', owner_id: 'u1' });
    });
    const authz = driverOf(orm, 'authz');
    const folders = async (): Promise<unknown> => (await historyOf(Report).of('r1')).map((e) => [e.op, e.after?.folder_id]);

    expect(worker(false)).to.deep.equal({ domains: false, keepsHistory: false, update: 'refused', bare: 'refused', late: 'refused' });
    expect(await authz.select().from('rpc_report').where('folder_id', 'f1')).to.have.length(1);
    expect(await authz.select().from('rpc_late')).to.have.length(0);
    expect(await folders()).to.deep.equal([['insert', 'f1']]);

    expect(worker(true)).to.deep.equal({ domains: false, keepsHistory: true, update: 'ran', bare: 'refused', late: 'ran' });
    expect(await authz.select().from('rpc_report')).to.have.length(1);
    expect(await folders()).to.deep.equal([
      ['insert', 'f1'],
      ['update', 'f2'],
    ]);
    expect(await authz.select().from('authz_state_history').where('subject_type', 'rpc_late')).to.have.length(1);
  });
});
