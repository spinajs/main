import 'mocha';
import { expect } from 'chai';
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { io } from 'socket.io-client';
import type { Socket as ClientSocket } from 'socket.io-client';
import { PROTOCOL_VERSION } from '@spinajs/http-socket';
import { tenantChanged } from '@spinajs/tenancy';
import '../src/socket.js';
import { TENANT_CLOSED_REASON, TenantSocketSweep } from '../src/socket-sweep.js';
import { connected, startSocketApp } from './support/sockets.js';
import type { SocketApp } from './support/sockets.js';
import { IdleTenantSocketSweep, disconnectNotice, field, writeTenants } from './support/socket-tenants.js';

const PACKAGE_DIR = fileURLToPath(new URL('..', import.meta.url));
const CHILD = fileURLToPath(new URL('./support/socket-child.ts', import.meta.url));
const BOUND_MS = 5_000;

/** The next value the child sends under `key`; rejects when the child exits first. */
function reply(child: ChildProcess, key: string): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const exited = (code: number | null): void => reject(new Error(`socket-child exited with ${String(code)} before it sent ${key}`));
    const on = (message: unknown): void => {
      const value = field(message, key);
      if (value === undefined) return;
      child.off('message', on);
      child.off('exit', exited);
      resolve(value);
    };
    child.on('message', on);
    child.once('exit', exited);
  });
}

describe('sockets of a suspended tenant in two processes', function () {
  this.timeout(90_000);

  let dir: string;
  let file: string;
  let child: ChildProcess | undefined;
  let here: SocketApp | undefined;
  let childUrl: string;
  const clients: ClientSocket[] = [];

  const connectThere = (auth: Record<string, unknown>): Promise<ClientSocket> => {
    const socket = io(childUrl, { path: '/socket.io', transports: ['websocket'], reconnection: false, forceNew: true, auth: { protocol: PROTOCOL_VERSION, ...auth } });
    clients.push(socket);
    return connected(socket);
  };

  before(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spinajs-tenant-sockets-'));
    file = path.join(dir, 'tenants.json');
    writeTenants(file, [
      { id: 'acme', state: 'active' },
      { id: 'globex', state: 'active' },
    ]);
    process.env.TENANT_SOCKETS_FILE = file;
    child = spawn(process.execPath, ['--no-warnings', '--experimental-specifier-resolution=node', '--loader', 'ts-node/esm', CHILD], {
      cwd: PACKAGE_DIR,
      env: { ...process.env, TS_NODE_PROJECT: `${PACKAGE_DIR}tsconfig.json`, TS_NODE_TRANSPILE_ONLY: 'true' },
      stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
    });
    const url = await reply(child, 'url');
    if (typeof url !== 'string') throw new Error('socket-child sent no url');
    childUrl = url;
    here = await startSocketApp('loopback', { registry: 'FileTenantRegistry' }, undefined, { register: (c) => c.register(IdleTenantSocketSweep).as(TenantSocketSweep), revalidateMs: 0 });
  });

  after(async () => {
    clients.splice(0).forEach((socket) => socket.close());
    child?.send({ exit: true });
    await here?.close();
    fs.rmSync(dir, { recursive: true, force: true });
    delete process.env.TENANT_SOCKETS_FILE;
  });

  it('ends the sockets of acme in both processes within 5 s of the message each receives, and only those', async () => {
    if (child === undefined || here === undefined) throw new Error('not started');
    const mine = await connected(here.connect({ user: 'alice', tenant: 'acme' }));
    const theirs = await connectThere({ user: 'alice', tenant: 'acme', clientId: 'there-acme' });
    await connectThere({ user: 'carol', tenant: 'globex', clientId: 'there-globex' });
    const notices = [disconnectNotice(mine, BOUND_MS), disconnectNotice(theirs, BOUND_MS)];

    writeTenants(file, [
      { id: 'acme', state: 'suspended' },
      { id: 'globex', state: 'active' },
    ]);
    const started = Date.now();
    child.send({ tenant: 'acme' });
    await tenantChanged('acme', here.app.container);

    expect(await Promise.all(notices)).to.deep.equal([{ reason: TENANT_CLOSED_REASON }, { reason: TENANT_CLOSED_REASON }]);
    expect(Date.now() - started).to.be.below(BOUND_MS);
    const open = reply(child, 'open');
    child.send({ report: true });
    expect(await open).to.deep.equal(['globex']);
  });
});
