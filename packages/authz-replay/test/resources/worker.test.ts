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

// A queue worker: its models and the package index, an Orm booted as an application, no HTTP and no authz domain.
// It writes without a principal, as a worker does: the guard of authz-orm reads selects only.
const WORKER = `
  const { DI } = await import('@spinajs/di');
  const { Configuration, FrameworkConfiguration } = await import('@spinajs/configuration');
  await import('@spinajs/log');
  const { Connection, Model, ModelBase, Orm, Primary } = await import('@spinajs/orm');
  const { SqliteOrmDriver } = await import('@spinajs/orm-sqlite');
  const { AUTHZ_CONNECTION, AuthzDomains } = await import('@spinajs/authz');
  const { AccessResource, Parent, registerAccessResource } = await import('@spinajs/authz-orm');
  const { HistoryCoverage, historyOf } = await import('@spinajs/orm-history');
  DI.setESMModuleSupport();
  class WorkerConfiguration extends FrameworkConfiguration {
    constructor() { super(); this.Env = 'development'; }
    loadSources() { this.Sources = []; }
    onLoad() { return JSON.parse(process.env.RPC_WORKER_CONFIG); }
  }
  DI.register(WorkerConfiguration).as(Configuration);
  DI.register(SqliteOrmDriver).as('orm-driver-sqlite');
  await DI.resolve(Configuration);
  await import('./lib/index.js');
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
  const { ResourceStreams } = await import('./lib/resources/streams.js');
  await DI.resolve(Orm);
  // Planned by the di.resolved.Orm listener, before any write: a write alone would plan it too.
  const atBoot = DI.resolve(ResourceStreams).knows(Doc);
  await Doc.update({ folder_id: 'f2' }).where('id', 'r1');
  // What a module imported after the boot does (a subpath that registers a job model, for one).
  registerAccessResource(Late, 'late', { parents: [{ column: 'folder_id', type: 'folder' }] });
  // Its first write is an update, so the late registration is seen for updates, not only inserts.
  await Late.update({ folder_id: 'f2' }).where('id', 'l0');
  await Late.insert({ id: 'l1', folder_id: 'f1' });
  await DI.resolve(ResourceStreams).settled();
  const covered = async (entity) => (await DI.resolve(HistoryCoverage).since('authz-state', 'sqlite', entity)) !== undefined;
  const ops = async (model, id) => (await historyOf(model).of(id)).map((e) => e.op);
  console.log(JSON.stringify({ domains: DI.get(AuthzDomains) !== undefined, atBoot, report: await ops(Doc, 'r1'), late: [...(await ops(Late, 'l0')), ...(await ops(Late, 'l1'))], covered: [await covered('rpc_report'), await covered('rpc_late')] }));
  await DI.get(Orm)?.dispose();
  process.exit(0);
`;

describe('a worker process that boots no authz domain', function () {
  this.timeout(120_000);
  const dir = mkdtempSync(join(tmpdir(), 'rpc-worker-'));
  const file = join(dir, 'worker.sqlite');
  const app = useTestApp(() => ({ config: fileConfig(file) }));

  after(() => rmSync(dir, { recursive: true, force: true }));

  it('records its resource writes from the moment its Orm is resolved, a model made a resource later included', async () => {
    const { orm } = await migrateTestDatabase(app().container);
    await asSystem(async () => {
      await Report.insert({ id: 'r1', folder_id: 'f1', owner_id: 'u1' });
    });
    // No model of this process maps rpc_late: the row is there before the worker makes Late a resource.
    await driverOf(orm, 'authz').insert().into('rpc_late').values({ id: 'l0', folder_id: 'f1' });
    const env: NodeJS.ProcessEnv = { ...process.env, RPC_WORKER_CONFIG: JSON.stringify(fileConfig(file)) };
    delete env.NODE_OPTIONS;
    // spawnSync blocks the event loop, so mocha's timeout cannot stop a worker that hangs: its own timeout does.
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', WORKER], { cwd: PKG_ROOT, encoding: 'utf8', env, timeout: 75_000, killSignal: 'SIGKILL' });
    expect(r.error, r.stderr).to.equal(undefined);
    expect(r.status, r.stderr).to.equal(0);
    const out = r.stdout.trim().split(/\r?\n/);
    expect(JSON.parse(out[out.length - 1])).to.deep.equal({ domains: false, atBoot: true, report: ['insert', 'update'], late: ['update', 'insert'], covered: [true, true] });
    expect((await historyOf(Report).of('r1')).map((e) => [e.op, e.after?.folder_id])).to.deep.equal([
      ['insert', 'f1'],
      ['update', 'f2'],
    ]);
    expect(await driverOf(orm, 'authz').select().from('authz_state_history').where('subject_type', 'rpc_late')).to.have.length(2);
  });
});
