import 'mocha';
import { expect } from 'chai';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve as resolvePath } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CacheService } from '@spinajs/cache';
import type { TestApp } from '@spinajs/testing';
import { DbTagBus } from '../src/index.js';
import { bootCacheApp, seed, sqlite, statements } from './support/app.js';
import { Invoice } from './support/models.js';

const PKG_ROOT = resolvePath(dirname(fileURLToPath(import.meta.url)), '..');

/** The second engine: a process of its own with its own Orm on the same sqlite file, this package loaded from lib/. */
const WRITER = `
  const { DI } = await import('@spinajs/di');
  const { Configuration, FrameworkConfiguration } = await import('@spinajs/configuration');
  const orm = await import('@spinajs/orm');
  const { SqliteOrmDriver } = await import('@spinajs/orm-sqlite');
  await import('@spinajs/log');
  const { registerCacheable } = await import('./lib/index.js');
  DI.setESMModuleSupport();
  class WriterConfiguration extends FrameworkConfiguration {
    constructor() { super(); this.Env = 'development'; }
    loadSources() { this.Sources = []; }
    onLoad() {
      return {
        logger: { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'trace', target: 'Empty' }] },
        db: { StrictTableCheck: false, DefaultConnection: 'main', Connections: [{ Driver: 'orm-driver-sqlite', Filename: process.env.CACHE_ORM_DB, Name: 'main', Migration: { Table: 'orm_migrations', Check: 'off' } }] },
      };
    }
  }
  class Invoice extends orm.ModelBase {}
  orm.Connection('main')(Invoice);
  orm.Model('invoice')(Invoice);
  orm.Primary()(Invoice.prototype, 'Id');
  registerCacheable(Invoice, { partitionBy: ['customer_id'] });
  DI.register(WriterConfiguration).as(Configuration);
  DI.register(SqliteOrmDriver).as('orm-driver-sqlite');
  await DI.resolve(Configuration);
  const db = await DI.resolve(orm.Orm);
  const driver = db.Connections.get('main');
  await driver.transaction(() => driver.update().in('invoice').update({ Status: 'paid' }).where('Id', 1));
  const rows = await driver.select().from('cache_tag_log');
  console.log(JSON.stringify({ logged: rows.length }));
  process.exit(0);
`;

function runWriter(file: string): unknown {
  const env: NodeJS.ProcessEnv = { ...process.env, CACHE_ORM_DB: file };
  delete env.NODE_OPTIONS;
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', WRITER], { cwd: PKG_ROOT, encoding: 'utf8', env, timeout: 60_000 });
  expect(run.status, run.stderr).to.eq(0);
  const lines = run.stdout.trim().split(/\r?\n/);
  const parsed: unknown = JSON.parse(lines[lines.length - 1]);
  return typeof parsed === 'object' && parsed !== null ? Reflect.get(parsed, 'logged') : undefined;
}

describe('two engines on one database', function () {
  this.timeout(120_000);

  let dir: string;
  let file: string;
  let app: TestApp;

  before(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cache-orm-engines-'));
    file = join(dir, 'engines.sqlite');
    app = await bootCacheApp({ db: { DefaultConnection: 'main', Connections: [sqlite('main', file)] }, cache: { orm: { tagLog: { pollMs: 3_600_000 } } } });
    await seed();
  });

  after(async () => {
    await app.dispose();
    rmSync(dir, { recursive: true, force: true });
  });

  it('drops a list cached here after a write on the other engine, within one poll', async () => {
    const sql = statements();
    try {
      const list = () => Invoice.where('customer_id', 1).orderBy('Id').cache({ ttl: '1m' });
      await list();
      await list();
      expect(sql.selects('customer_id')).to.have.length(1);

      const bus = (await app.resolve(CacheService)).bus;
      if (!(bus instanceof DbTagBus)) throw new Error('the bus is not DbTagBus');
      await bus.poll();
      expect(runWriter(file)).to.be.above(0);

      expect(await bus.poll()).to.be.above(0);
      const after: Invoice[] = await list();
      expect(after[0].Status).to.eq('paid');
      expect(sql.selects('customer_id')).to.have.length(2);
    } finally {
      sql.restore();
    }
  });
});
