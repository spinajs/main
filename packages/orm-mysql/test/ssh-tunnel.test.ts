import { QueryContext, WriteOutcomeUnknown } from '@spinajs/orm';
import * as chai from 'chai';
import { unlinkSync, writeFileSync } from 'fs';
import 'mocha';
import * as mysql from 'mysql2';
import { AddressInfo, Server, Socket, connect as connectTcp, createServer } from 'net';
import { tmpdir } from 'os';
import { join } from 'path';
import ssh2 from 'ssh2';

import { MySqlSSHOrmDriver } from '../src/index.js';

const expect = chai.expect;
const { Server: SSHServer, utils: sshUtils } = ssh2;

/** The members of mysql2's server-side connection these tests use; it is not in mysql2's public typings. */
interface ServerConnection {
  stream: Socket;
  serverHandshake(options: object): void;
  on(event: string, listener: (sql: string) => void): void;
  writeOk(): void;
}

const listen = (server: Server) => new Promise<number>((resolve) => server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port)));

describe('MySQL over an SSH tunnel that drops', function () {
  this.timeout(10000);

  const HELD = 'SELECT held';
  const HELD_WRITE = 'UPDATE held SET n = n + 1';
  const keyFile = join(tmpdir(), `orm-mysql-ssh-tunnel-test-${process.pid}`);

  let driver: MySqlSSHOrmDriver;
  let database: Server;
  let bastion: Server;
  /** One socket per tunnel, in the order they were opened. */
  let tunnels: Socket[];
  let received: string[];
  /** Runs when the first `HELD` or `HELD_WRITE` arrives, which then gets no answer. */
  let onHeld: ((connection: ServerConnection) => void) | undefined;

  beforeEach(async () => {
    tunnels = [];
    received = [];

    // createServer and its wrapped net server are not in mysql2's public typings
    const mysqlServer = (mysql as unknown as { createServer(): { on(event: 'connection', listener: (c: ServerConnection) => void): void; _server: Server } }).createServer();
    mysqlServer.on('connection', (connection) => {
      connection.serverHandshake({ protocolVersion: 10, serverVersion: '8.0.0', connectionId: 1, statusFlags: 2, characterSet: 8, capabilityFlags: 0xffffff });
      connection.on('error', () => undefined);
      connection.on('stmt_prepare', () => connection.writeOk());
      connection.on('query', (sql) => {
        received.push(sql);
        const held = sql === HELD || sql === HELD_WRITE ? onHeld : undefined;
        if (held) {
          onHeld = undefined;
          held(connection);
          return;
        }
        connection.writeOk();
      });
    });
    database = mysqlServer._server;

    // ssh2 cannot parse about 1 in 250 of the ed25519 keys it generates
    const keys = sshUtils.generateKeyPairSync('ecdsa', { bits: 256 });
    writeFileSync(keyFile, keys.private);
    const sshd = new SSHServer({ hostKeys: [keys.private] }, (client) => {
      client.on('error', () => undefined);
      client.on('authentication', (ctx) => ctx.accept());
      client.on('tcpip', (accept, _reject, info) => {
        const channel = accept();
        const socket = connectTcp(info.destPort, info.destIP);
        channel.pipe(socket).pipe(channel);
        socket.on('error', () => channel.close());
        channel.on('close', () => socket.destroy());
      });
    });
    bastion = createServer((socket) => {
      tunnels.push(socket);
      sshd.injectSocket(socket);
    });

    driver = new MySqlSSHOrmDriver({
      Driver: 'orm-driver-mysql-ssh',
      Name: 'tunnelled',
      Host: '127.0.0.1',
      Port: await listen(database),
      User: 'u',
      Password: 'p',
      Pool: { Max: 1 },
      Resilience: { HealthCheckInterval: 0, RetryDelay: 1 },
      SSH: { Host: '127.0.0.1', Port: await listen(bastion), User: 'deploy', PrivateKey: keyFile },
    });
    const ignore = () => undefined;
    // the package's unit-test idiom (pool.test.ts): built with new, so the log is a fake
    (driver as unknown as { Log: unknown }).Log = { info: ignore, warn: ignore, debug: ignore, trace: ignore, error: ignore };
    await driver.connect();
  });

  afterEach(async () => {
    // a pool that failed to close rejects every later close too
    await driver.disconnect().catch(() => undefined);
    tunnels.forEach((socket) => socket.destroy());
    bastion.close();
    database.close();
    unlinkSync(keyFile);
  });

  const read = (sql: string) => driver.executeOnDb(sql, [], QueryContext.Select);

  it('runs the statement it interrupted, and those that waited, over a new tunnel', async () => {
    onHeld = () => tunnels[0].resetAndDestroy();

    await Promise.all([read(HELD), read('SELECT 1'), read('SELECT 2')]);

    expect(tunnels).to.have.length.above(1);
    expect(received.filter((sql) => sql === HELD)).to.have.length(2);
  });

  it('sends a write it interrupted once, and runs one that waited over a new tunnel', async () => {
    const waiting = 'UPDATE waiting SET n = n + 1';
    onHeld = () => tunnels[0].resetAndDestroy();

    const write = (sql: string) => driver.executeOnDb(sql, [], QueryContext.Update);
    const waited = write(HELD_WRITE).then(() => undefined, (err: unknown) => err);
    const [outcome] = await Promise.all([waited, write(waiting)]);

    expect(outcome).to.be.instanceOf(WriteOutcomeUnknown);
    expect(received.filter((sql) => sql.startsWith('UPDATE'))).to.deep.equal([HELD_WRITE, waiting]);
  });

  it('runs a statement issued after the drop over a new tunnel', async () => {
    const closed = new Promise((resolve) => tunnels[0].once('close', resolve));
    tunnels[0].end();
    await closed;

    await read('SELECT 1');

    expect(tunnels).to.have.length(2);
  });

  it('settles a statement whose database connection closed behind a tunnel that stays open', async () => {
    onHeld = (connection) => connection.stream.destroy();

    await read(HELD);

    expect(received.filter((sql) => sql === HELD)).to.have.length(2);
  });

  it('ends the tunnel when the pool fails to close', async () => {
    const closed = new Promise((resolve) => tunnels[0].once('close', resolve));
    const held = new Promise<ServerConnection>((resolve) => (onHeld = resolve));
    const write = driver.executeOnDb(HELD_WRITE, [], QueryContext.Update).catch(() => undefined);
    const connection = await held;

    // the pool waits for the running write, and then finds its connection gone
    const disconnected = driver.disconnect().then(() => 'closed', () => 'rejected');
    connection.stream.destroy();

    expect(await disconnected).to.equal('rejected');
    await write;
    await closed;
  });

  it('leaves a dedicated connection open when a reconnect replaces the tunnel of the pool', async () => {
    const dedicated = await driver.openDedicatedConnection();
    const replaced = new Promise((resolve) => tunnels[0].once('close', resolve));

    await driver.connect();
    await replaced;

    await dedicated.query('SELECT dedicated');
    expect(received).to.include('SELECT dedicated');
    await dedicated.end();
  });

  it('ends the tunnel of a dedicated connection with the connection', async () => {
    const ended = await driver.openDedicatedConnection();
    const destroyed = await driver.openDedicatedConnection();
    const closed = tunnels.slice(1).map((tunnel) => new Promise((resolve) => tunnel.once('close', resolve)));
    expect(closed).to.have.length(2);

    await ended.end();
    destroyed.destroy();

    await Promise.all(closed);
  });
});
