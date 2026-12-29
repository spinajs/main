import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import 'mocha';
import { createHash } from 'crypto';
import { writeFileSync, unlinkSync } from 'fs';
import { AddressInfo, Server, connect as connectTcp } from 'net';
import { tmpdir } from 'os';
import { join } from 'path';
import * as mysql from 'mysql2';
import ssh2, { type Connection as SSHConnection } from 'ssh2';
import { DI } from '@spinajs/di';
import { CatalogReader, ConnectionState, OrmException } from '@spinajs/orm';
import { MySqlCatalogReader, MySqlOrmDriver, MySqlSSHOrmDriver } from '../src/index.js';

const expect = chai.expect;
const { Server: SSHServer, utils: sshUtils } = ssh2;
chai.use(chaiAsPromised);

class ProbeDriver extends MySqlOrmDriver {
  public probe() {
    return this.Lifecycle.resolvedPoolOptions();
  }
}

describe('pool metrics', () => {
  it('reports zeros before the pool exists rather than throwing', () => {
    const d = new ProbeDriver({ Driver: 'orm-driver-mysql', Name: 'x' } as any);

    expect(d.poolMetrics()).to.deep.equal({ Size: 0, InUse: 0, Waiting: 0 });
  });

  it('reads mysql2s internal pool bookkeeping', () => {
    const d = new ProbeDriver({ Driver: 'orm-driver-mysql', Name: 'x' } as any);
    (d as any).Pool = {
      _allConnections: [1, 2, 3, 4],
      _freeConnections: [1],
      _connectionQueue: [1, 2],
    };

    expect(d.poolMetrics()).to.deep.equal({ Size: 4, InUse: 3, Waiting: 2 });
  });

  it('degrades to zeros when mysql2 renames its internals', () => {
    const d = new ProbeDriver({ Driver: 'orm-driver-mysql', Name: 'x' } as any);
    (d as any).Pool = {};

    expect(d.poolMetrics()).to.deep.equal({ Size: 0, InUse: 0, Waiting: 0 });
  });
});

describe('pool options', () => {
  it('defaults when nothing is configured', () => {
    const d = new ProbeDriver({ Driver: 'orm-driver-mysql', Name: 'x' } as any);

    expect(d.probe()).to.deep.equal({ Min: 0, Max: 10, IdleTimeout: 30000, AcquireTimeout: 10000 });
  });

  it('carries every configured field through', () => {
    const d = new ProbeDriver({
      Driver: 'orm-driver-mysql',
      Name: 'x',
      Pool: { Min: 2, Max: 20, IdleTimeout: 1000, AcquireTimeout: 500 },
    } as any);

    expect(d.probe()).to.deep.equal({ Min: 2, Max: 20, IdleTimeout: 1000, AcquireTimeout: 500 });
  });
});

/** The members of mysql2's server-side connection these tests use; it is not in mysql2's public typings. */
interface FakeServerConnection {
  clientHelloReply: { charsetNumber: number; connectAttributes: Record<string, string> };
  serverHandshake(options: object): void;
  on(event: string, listener: (sql: string) => void): void;
  writeOk(): void;
  writeColumns(columns: object[]): void;
  writeTextRow(row: string[]): void;
  writeEof(): void;
  writeError(error: { code: number; message: string }): void;
}

/**
 * A mysql2 protocol server that accepts any login and answers every query with OK, so
 * connect() can be exercised without a database.
 */
async function fakeMySqlServer() {
  const clients: FakeServerConnection[] = [];
  const statements: string[][] = [];
  const state = { refuseSet: false, sqlMode: 'STRICT_TRANS_TABLES' };
  // createServer and its wrapped net server are not in mysql2's public typings
  const server: { on(event: 'connection', listener: (conn: FakeServerConnection) => void): void; listen(port: number, host: string, cb: () => void): void; _server: Server } = (mysql as any).createServer();

  server.on('connection', (conn) => {
    const received: string[] = [];
    statements.push(received);
    conn.serverHandshake({ protocolVersion: 10, serverVersion: '8.0.0', connectionId: clients.length + 1, statusFlags: 2, characterSet: 8, capabilityFlags: 0xffffff });
    conn.on('error', () => undefined);
    conn.on('query', (sql: string) => {
      received.push(sql);
      if (sql.includes('@@sql_mode')) {
        conn.writeColumns([{ catalog: 'def', schema: '', table: '', orgTable: '', name: 'mode', orgName: '', characterSet: 33, columnLength: 1024, columnType: 253, flags: 0, decimals: 0 }]);
        conn.writeTextRow([state.sqlMode]);
        conn.writeEof();
        return;
      }
      conn.writeOk();
    });
    // mysql2's server emits a SET query (the driver's per-connection `SET time_zone`) as stmt_prepare, not query
    conn.on('stmt_prepare', (sql: string) => {
      received.push(sql);
      if (state.refuseSet) {
        conn.writeError({ code: 1298, message: 'Unknown or incorrect time zone' });
      } else {
        conn.writeOk();
      }
    });
    clients.push(conn);
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

  return {
    clients,
    /** The statements each connection received, in connection order. */
    statements,
    state,
    port: (server._server.address() as AddressInfo).port,
    close: () => new Promise<void>((resolve) => server._server.close(() => resolve())),
  };
}

const silenced = <T>(driver: T): T => {
  (driver as any).Log = { info: () => undefined, warn: () => undefined, debug: () => undefined, trace: () => undefined };
  return driver;
};

/** An SSH server that forwards every channel, and the options to reach it. */
async function fakeBastion() {
  const keyFile = join(tmpdir(), `orm-mysql-ssh-test-${process.pid}`);
  // ssh2 cannot parse about 1 in 250 of the ed25519 keys it generates
  writeFileSync(keyFile, sshUtils.generateKeyPairSync('ecdsa', { bits: 256 }).private);

  const host = sshUtils.generateKeyPairSync('ecdsa', { bits: 256 });
  const sessions: SSHConnection[] = [];
  const sshd = new SSHServer({ hostKeys: [host.private] }, (client) => {
    sessions.push(client);
    client.on('authentication', (ctx) => ctx.accept());
    client.on('tcpip', (accept, _reject, info) => {
      const channel = accept();
      const socket = connectTcp(info.destPort, info.destIP);
      channel.pipe(socket).pipe(channel);
      socket.on('error', () => channel.close());
    });
    client.on('error', () => undefined);
  });
  await new Promise<void>((resolve) => sshd.listen(0, '127.0.0.1', resolve));

  return {
    sessions,
    /** As `ssh-keygen -lf` prints it: the hash of the key blob of the public key file. */
    fingerprint: `SHA256:${createHash('sha256').update(Buffer.from(host.public.split(' ')[1], 'base64')).digest('base64').replace(/=+$/, '')}`,
    ssh: { Host: '127.0.0.1', Port: (sshd.address() as AddressInfo).port, User: 'deploy', PrivateKey: keyFile },
    close: async () => {
      await new Promise((resolve) => sshd.close(resolve));
      unlinkSync(keyFile);
    },
  };
}

const getConnection = (pool: mysql.Pool) => new Promise<mysql.PoolConnection>((resolve, reject) => pool.getConnection((err, c) => (err ? reject(err) : resolve(c))));

describe('connect', function () {
  this.timeout(10000);

  let server: Awaited<ReturnType<typeof fakeMySqlServer>>;
  let driver: MySqlOrmDriver;

  const options = (extra: any = {}) => ({ Driver: 'orm-driver-mysql', Name: 'x', Host: '127.0.0.1', Port: server.port, User: 'u', Password: 'p', Resilience: { HealthCheckInterval: 0 }, ...extra });

  beforeEach(async () => {
    server = await fakeMySqlServer();
  });

  afterEach(async () => {
    await driver?.disconnect().catch(() => undefined);
    await server.close();
  });

  it('passes Encoding and Options to mysql2', async () => {
    driver = silenced(new MySqlOrmDriver(options({ Encoding: 'LATIN1_SWEDISH_CI', Options: { connectAttributes: { app: 'shop' } } }) as any));
    await driver.connect();

    expect(server.clients[0].clientHelloReply.charsetNumber).to.equal(8);
    expect(server.clients[0].clientHelloReply.connectAttributes.app).to.equal('shop');
    expect(driver.Lifecycle.State).to.equal(ConnectionState.Connected);
  });

  it('refuses a server whose sql_mode has NO_BACKSLASH_ESCAPES and closes the pool', async () => {
    server.state.sqlMode = 'STRICT_TRANS_TABLES,NO_BACKSLASH_ESCAPES';
    driver = silenced(new MySqlOrmDriver(options()));

    await expect(driver.connect()).to.be.rejectedWith(OrmException, 'connection x: the sql_mode of the server contains NO_BACKSLASH_ESCAPES');
    expect(driver.Lifecycle.State).to.equal(ConnectionState.Disconnected);
    expect(driver.poolMetrics().Size).to.equal(0);
  });

  it('ends the replaced pool once its borrowed connection is back', async () => {
    driver = silenced(new MySqlOrmDriver(options() as any));
    await driver.connect();

    const first = (driver as any).Pool as mysql.Pool;
    const borrowed = await getConnection(first);
    await driver.connect();

    await new Promise<void>((resolve, reject) => borrowed.query('SELECT 1', (err) => (err ? reject(err) : resolve())));
    borrowed.release();
    await new Promise((resolve) => setTimeout(resolve, 1200));

    await expect(getConnection(first)).to.be.rejectedWith('Pool is closed.');
  });

  it('keeps the working pool when a reconnect fails', async () => {
    driver = silenced(new MySqlOrmDriver(options() as any));
    await driver.connect();
    const first = (driver as any).Pool as mysql.Pool;

    driver.Options.Port = 1;
    await expect(driver.connect()).to.be.rejected;

    expect((driver as any).Pool).to.equal(first);
    (await getConnection(first)).release();
  });

  it('tunnels every pooled connection through its own SSH channel', async () => {
    const bastion = await fakeBastion();

    try {
      driver = silenced(new MySqlSSHOrmDriver(options({ Pool: { Max: 2 }, SSH: bastion.ssh })));
      await driver.connect();

      const pool = (driver as any).Pool as mysql.Pool;
      const [a, b] = await Promise.all([getConnection(pool), getConnection(pool)]);
      const query = (c: mysql.PoolConnection) => new Promise<void>((resolve, reject) => c.query('SELECT 1', (err) => (err ? reject(err) : resolve())));
      await Promise.all([query(a), query(b)]);
      a.release();
      b.release();

      expect(server.clients.length).to.equal(2);
      expect(driver.Lifecycle.State).to.equal(ConnectionState.Connected);

      const dedicated = await driver.openDedicatedConnection();
      await dedicated.query('SELECT 1');
      dedicated.destroy();

      expect(server.clients.length, 'the dedicated connection takes a channel of its own').to.equal(3);
    } finally {
      await driver.disconnect();
      await bastion.close();
    }
  });

  describe('bastion host key', () => {
    let bastion: Awaited<ReturnType<typeof fakeBastion>>;
    let warnings: string[];

    const tunnelled = (ssh: object) => {
      const tunnel = silenced(new MySqlSSHOrmDriver(options({ SSH: { ...bastion.ssh, ...ssh } })));
      warnings = [];
      tunnel['Log'].warn = (_fields: unknown, message: string) => void warnings.push(message);
      driver = tunnel;
      return tunnel;
    };

    beforeEach(async () => {
      bastion = await fakeBastion();
    });

    afterEach(async () => {
      await driver.disconnect();
      await bastion.close();
    });

    it('connects without a warning when the key has the expected fingerprint', async () => {
      await tunnelled({ HostFingerprint: bastion.fingerprint }).connect();

      expect(driver.Lifecycle.State).to.equal(ConnectionState.Connected);
      expect(warnings).to.deep.equal([]);
    });

    it('refuses a bastion with another key and names both fingerprints', async () => {
      const expected = 'SHA256:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';

      await expect(tunnelled({ HostFingerprint: expected }).connect()).to.be.rejectedWith(OrmException, `the host key of 127.0.0.1 is ${bastion.fingerprint}, SSH.HostFingerprint expects ${expected}`);
      expect(server.clients).to.have.length(0);
    });

    it('warns once at connect when no fingerprint is configured', async () => {
      await tunnelled({}).connect();

      expect(warnings).to.have.length(1);
      expect(warnings[0]).to.contain('SSH.HostFingerprint');
    });

    it('logs an error of the tunnel after it opened', async () => {
      const tunnel = tunnelled({ HostFingerprint: bastion.fingerprint });
      await tunnel.connect();
      tunnel['SshClient'].emit('error', new Error('Keepalive timeout'));

      expect(warnings).to.have.length(1);
      expect(warnings[0]).to.contain('ssh tunnel error');
    });
  });

  it('opens a dedicated connection outside the pool', async () => {
    driver = silenced(new MySqlOrmDriver(options({ Pool: { Max: 1 } })));
    await driver.connect();

    const dedicated = await driver.openDedicatedConnection();
    await dedicated.query('SELECT 1');
    dedicated.destroy();

    expect(server.clients.length).to.equal(2);
    expect(driver.poolMetrics().Size).to.equal(1);
  });

  it('sets the session zone on a dedicated connection', async () => {
    driver = silenced(new MySqlOrmDriver(options({ Pool: { Max: 1 }, TimeZone: 'UTC' })));
    await driver.connect();

    const dedicated = await driver.openDedicatedConnection();
    dedicated.destroy();

    expect(server.statements[server.statements.length - 1]).to.include("SET time_zone = '+00:00'");
  });

  it('refuses a dedicated connection whose session zone cannot be set', async () => {
    driver = silenced(new MySqlOrmDriver(options({ Pool: { Max: 1 }, TimeZone: 'UTC' })));
    await driver.connect();
    server.state.refuseSet = true;

    await expect(driver.openDedicatedConnection()).to.be.rejectedWith('could not set the session time zone of connection x to +00:00');
  });
});

describe('tableInfo', () => {
  class CannedDriver extends MySqlOrmDriver {
    public statements: string[] = [];

    constructor(private canned: (stmt: string) => any[]) {
      super({ Driver: 'orm-driver-mysql', Name: 'x', Database: 'shop' } as any);
      silenced(this);
      // built with new, not resolved: the schema builder needs a container holding the catalog reader
      this.Container = DI.child();
      this.Container.register(MySqlCatalogReader).as(CatalogReader);
    }

    public executeOnDb(stmt: string): Promise<any> {
      this.statements.push(stmt);
      return Promise.resolve(this.canned(stmt));
    }
  }

  it('returns null for a table that does not exist', async () => {
    const d = new CannedDriver(() => []);

    expect(await d.schema().tableInfo('missing')).to.equal(null);
  });

  it('reads the indexes of the table in the requested schema', async () => {
    const column = { COLUMN_NAME: 'Id', DATA_TYPE: 'int', IS_NULLABLE: 'NO', EXTRA: 'auto_increment', COLUMN_DEFAULT: null };
    const d = new CannedDriver((stmt) => {
      if (stmt.startsWith('SELECT')) return [column];
      if (stmt.startsWith('SHOW FULL TABLES')) return [{ Table_type: 'BASE TABLE' }];
      return [{ Key_name: 'PRIMARY', Column_name: 'Id', Non_unique: 0 }];
    });

    const [id] = await d.schema().tableInfo('orders', 'archive');

    expect(d.statements[2]).to.equal('SHOW INDEXES FROM `orders` FROM `archive`');
    expect(id.PrimaryKey).to.equal(true);
  });
});
