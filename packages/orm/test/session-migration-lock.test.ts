import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import 'mocha';
import { IMigrationLockRequest, IMigrationLockSession, MigrationLockLostException, OrmException, SessionMigrationLock } from '../src/index.js';
import { OrmDriver } from '../src/driver.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Polls until `done()` or the deadline; the caller asserts afterwards. A busy process fires timers late, never early. */
const until = async (done: () => boolean, ms = 5_000) => {
  const deadline = Date.now() + ms;
  while (!done() && Date.now() < deadline) {
    await delay(10);
  }
};

const request = (over: Partial<IMigrationLockRequest> = {}): IMigrationLockRequest => ({ key: 'k', lockTable: 'spinajs_migration_lock', timeout: 2_000, staleAfter: 600_000, ...over });

/** One shared fake server: `holder` owns the session lock. */
class Server {
  public holder: FakeSession | undefined;
  public events: string[] = [];
}

class FakeSession implements IMigrationLockSession {
  public readonly name = 'fake lock (k)';
  public dead = false;
  public asked = 0;

  constructor(
    protected server: Server,
    protected id: string,
  ) {}

  public async tryLock() {
    this.server.events.push(`try:${this.id}`);
    if (this.server.holder && this.server.holder !== this) {
      return false;
    }
    this.server.holder = this;
    return true;
  }

  public async isLocked() {
    this.asked++;
    if (this.dead) {
      throw new Error('socket closed');
    }
    return this.server.holder === this;
  }

  public async unlock() {
    if (this.dead) {
      throw new Error('socket closed');
    }
    this.server.events.push(`unlock:${this.id}`);
    if (this.server.holder === this) {
      this.server.holder = undefined;
    }
  }

  public async close() {
    this.server.events.push(`close:${this.id}`);
  }
}

class FakeSessionLock extends SessionMigrationLock {
  public session: FakeSession;
  public debugs: string[] = [];
  public warnings: string[] = [];

  constructor(
    protected server: Server,
    protected id: string,
  ) {
    super({ Options: { Name: 'x' } } as OrmDriver);
  }

  protected async openSession() {
    this.session = new FakeSession(this.server, this.id);
    return this.session;
  }

  protected async isLockedByAnySession() {
    return this.server.holder !== undefined;
  }
}

// the base class logs through an @Logger getter on its own prototype; this one shadows it
Object.defineProperty(FakeSessionLock.prototype, 'Log', {
  get(this: FakeSessionLock) {
    return { debug: (_: unknown, message: string) => this.debugs.push(message), warn: (_: unknown, message: string) => this.warnings.push(message) };
  },
});

describe('SessionMigrationLock', () => {
  it('takes the session lock, and at release unlocks and closes the session', async () => {
    const server = new Server();
    const lock = await new FakeSessionLock(server, 'a').acquire(request());

    expect(lock.holder).to.eq('fake lock (k)');
    await lock.assertHeld();
    await lock.release();

    expect(server.events).to.eql(['try:a', 'unlock:a', 'close:a']);
  });

  it('polls while another session holds the lock, then times out naming it and closes its own session', async () => {
    const server = new Server();
    const first = await new FakeSessionLock(server, 'a').acquire(request());

    await expect(new FakeSessionLock(server, 'b').acquire(request({ timeout: 700 }))).to.be.rejectedWith(OrmException, 'Could not acquire migration lock on connection x within 700ms - another migration run holds fake lock (k)');
    expect(server.events.filter((e) => e === 'try:b').length).to.be.greaterThan(1);
    expect(server.events).to.include('close:b');

    await first.release();
    await (await new FakeSessionLock(server, 'b').acquire(request({ timeout: 700 }))).release();
  }).timeout(5_000);

  it('assertHeld() reports a lost session lock and a dead session as MigrationLockLostException', async () => {
    const server = new Server();
    const locker = new FakeSessionLock(server, 'a');
    const lock = await locker.acquire(request());

    server.holder = undefined;
    await expect(lock.assertHeld()).to.be.rejectedWith(MigrationLockLostException, 'Migration lock on connection x was lost: its session no longer holds fake lock (k)');

    server.holder = locker.session;
    locker.session.dead = true;
    await expect(lock.assertHeld()).to.be.rejectedWith(MigrationLockLostException, /no longer holds fake lock \(k\) \( socket closed \)/);
  });

  it('release() after the session died closes the session and does not reject', async () => {
    const server = new Server();
    const locker = new FakeSessionLock(server, 'a');
    const lock = await locker.acquire(request());
    locker.session.dead = true;

    await expect(lock.assertHeld()).to.be.rejectedWith(MigrationLockLostException);
    await lock.release();

    expect(server.events).to.eql(['try:a', 'close:a']);
    expect(locker.debugs).to.have.length(1);
  });

  it('isHeld() is true while a session holds the lock', async () => {
    const server = new Server();
    const locker = new FakeSessionLock(server, 'probe');

    expect(await locker.isHeld(request())).to.be.false;
    server.holder = new FakeSession(server, 'a');
    expect(await locker.isHeld(request())).to.be.true;
  });

  it('keeps the session busy while held: asks it every StaleAfter / 3, and stops at release', async () => {
    const locker = new FakeSessionLock(new Server(), 'a');
    const lock = await locker.acquire(request({ staleAfter: 300 }));

    await until(() => locker.session.asked >= 3);
    expect(locker.session.asked, 'keep-alive queries while held').to.be.at.least(3);

    await lock.release();
    const asked = locker.session.asked;
    await delay(300);
    expect(locker.session.asked, 'none after release').to.eq(asked);
  });

  it('a keep-alive that finds the session gone marks the lock lost for good', async () => {
    const locker = new FakeSessionLock(new Server(), 'a');
    const lock = await locker.acquire(request({ staleAfter: 300 }));

    locker.session.dead = true;
    await until(() => locker.warnings.length > 0);
    // the session answers again, but whatever it holds now, the lock was gone in between
    locker.session.dead = false;

    await expect(lock.assertHeld()).to.be.rejectedWith(MigrationLockLostException, /no longer holds fake lock \(k\) \( socket closed \)/);
    expect(locker.warnings).to.have.length(1);
    await lock.release();
  });
});
