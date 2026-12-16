import 'mocha';
import { expect } from 'chai';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DI } from '@spinajs/di';

import { OutboxRelay, OutboxStore, QueueHeaders, QueueMessageHook } from '../src/index.js';
import type { IQueueMessage } from '../src/index.js';
import { OrderPlaced, T0, bootOutbox, broker, disposeOutbox, outboxRows } from './support/outbox-env.js';

const PACKAGE_DIR = fileURLToPath(new URL('..', import.meta.url));
const CHILD = fileURLToPath(new URL('./support/relay-child.ts', import.meta.url));

function runRelay(dbDir: string): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--no-warnings', '--experimental-specifier-resolution=node', '--loader', 'ts-node/esm', CHILD, dbDir], {
      cwd: PACKAGE_DIR,
      env: { ...process.env, TS_NODE_PROJECT: join(PACKAGE_DIR, 'tsconfig.json') },
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d: Buffer) => (stdout += d.toString()));
    child.stderr.on('data', (d: Buffer) => (stderr += d.toString()));
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

class RegistryDown extends QueueMessageHook {
  public beforeEmit(): void {}

  public aroundHandle<T>(_message: IQueueMessage, next: () => Promise<T>): Promise<T> {
    return next();
  }

  public override beforeRelay(): Promise<boolean> {
    return Promise.reject(new Error('registry down'));
  }
}

describe('queue outbox: the relay of another process never sends a row a hook refuses', function () {
  this.timeout(120_000);
  let dbDir: string;

  beforeEach(() => {
    dbDir = mkdtempSync(join(tmpdir(), 'spinajs-relay-'));
  });

  afterEach(async () => {
    await disposeOutbox();
    rmSync(dbDir, { recursive: true, force: true });
  });

  it("drops the refused tenant's unsent row in the other process, and sends the other one", async () => {
    const env = await bootOutbox({ dbDir });
    const emit = (id: string, tenant: string) => env.orders.transaction(() => env.queue.emit(new OrderPlaced({ OrderId: id, Headers: { [QueueHeaders.Tenant]: tenant } })));
    await emit('1', 'acme');
    await emit('2', 'globex');
    // the deleting process lets go of the files; the serving one relays
    await disposeOutbox();

    const run = await runRelay(dbDir);
    expect(run.code, run.stderr || run.stdout).to.eq(0);
    expect(JSON.parse(run.stdout.slice(run.stdout.indexOf('[')))).to.deep.eq(['2']);

    const after = await bootOutbox({ dbDir });
    const rows = (await outboxRows(after.orders)).map((row) => [(JSON.parse(row.Message) as { OrderId: string }).OrderId, row.Status]);
    expect(rows).to.deep.eq([['2', 'published']]);
  });
});

describe('queue outbox: a refused or unanswered relay in this process', function () {
  this.timeout(120_000);
  afterEach(disposeOutbox);

  it('counts a hook that rejects as a failed publish: the row is kept for its retry and never sent', async () => {
    const env = await bootOutbox({ register: () => DI.register(RegistryDown).as(QueueMessageHook) });
    await env.orders.transaction(() => env.queue.emit(new OrderPlaced({ OrderId: '1', Headers: { [QueueHeaders.Tenant]: 'acme' } })));

    await (await DI.resolve(OutboxRelay, [{ replicaId: 'r1', autoStart: false }])).tick();

    expect(broker.sent).to.deep.eq([]);
    const [row] = await outboxRows(env.orders);
    expect(row).to.include({ Status: 'pending', Attempts: 1, LastError: 'registry down' });
  });

  it('drops a row only under the claim it holds', async () => {
    const env = await bootOutbox();
    await env.orders.transaction(() => env.queue.emit(new OrderPlaced({ OrderId: '1' })));
    const store = new OutboxStore(env.orders);
    const [due] = await store.due(T0, 10);
    const claim = await store.claim(due, 'r1', 30_000, T0);
    if (!claim) throw new Error('expected the claim');
    await store.release(claim);

    expect(await store.drop(claim)).to.eq(false);
    expect(await outboxRows(env.orders)).to.have.length(1);

    const again = await store.claim((await store.due(T0, 10))[0], 'r2', 30_000, T0);
    if (!again) throw new Error('expected the second claim');
    expect(await store.drop(again)).to.eq(true);
    expect(await outboxRows(env.orders)).to.deep.eq([]);
  });
});
