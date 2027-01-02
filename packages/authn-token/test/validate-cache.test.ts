import 'mocha';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sinon from 'sinon';
import { CacheStore, MemoryCacheStore, NamedCache } from '@spinajs/cache';
import { DI, Injectable, NewInstance } from '@spinajs/di';
import { Configuration } from '@spinajs/configuration';
import { AuthnAudit } from '@spinajs/authn/audit';
import { ALL_CREDENTIALS_TAG, credentialTag, identityTag } from '@spinajs/authn/contracts';
import type { AuthnContext, IdentityRef, IdentityStatus, TokenCreateOptions } from '@spinajs/authn/contracts';
import { FakeClock, FakeIdentityStore } from '@spinajs/authn-testing';
import { FakeTransport, FakeWire, ProcessBus } from '@spinajs/message-bus/testing';

import '../src/generator.js';
import { DbTokenService, NoTokenProfilesPolicy } from '../src/service/index.js';
import { V3DbConfiguration, bootV3Db, insertUserRow, shutdownV3Db, v3Connection } from './v3/db.js';
import { tokenServiceOver } from './v3/services.js';

const SECOND = 1000;
const HOUR = 3600 * SECOND;
const DAY = 24 * HOUR;
const TTL_PATH = ['authn', 'token', 'cache', 'ttlSeconds'];

type Executor = { executeOnDb(stmt: unknown, params: unknown[], context: unknown): Promise<unknown> };

/** Every statement the sqlite connection runs until `restore()`. */
function recordStatements(): { readonly statements: string[]; reset(): void; restore(): void } {
  const driver = v3Connection() as unknown as Executor;
  const run = driver.executeOnDb.bind(driver);
  const statements: string[] = [];
  driver.executeOnDb = (stmt: unknown, params: unknown[], context: unknown) => {
    statements.push(String(stmt));
    return run(stmt, params, context);
  };
  return {
    statements,
    reset: () => void statements.splice(0),
    restore: () => {
      // The own property shadows the driver's method; removing it brings the method back.
      delete (driver as Partial<Executor>).executeOnDb;
    },
  };
}

/** A FakeIdentityStore that counts status reads and can hold them until released. */
class CountingIdentityStore extends FakeIdentityStore {
  public statusCalls = 0;
  public gate: Promise<void> | null = null;

  public async status(id: IdentityRef): Promise<IdentityStatus> {
    this.statusCalls++;
    if (this.gate) {
      await this.gate;
    }
    return super.status(id);
  }
}

describe('DbTokenService validation cache', function () {
  this.timeout(30000);

  let clock: FakeClock;
  let recorder: ReturnType<typeof recordStatements>;
  let savedTtl: unknown;

  before(async () => {
    await bootV3Db();
  });

  after(async () => {
    await shutdownV3Db();
  });

  beforeEach(async () => {
    await v3Connection().del().from('rbac_access_tokens').where(true);
    savedTtl = DI.get(Configuration)!.get(TTL_PATH);
    clock = new FakeClock();
    clock.install();
    recorder = recordStatements();
  });

  afterEach(() => {
    recorder.restore();
    clock.uninstall();
    DI.get(Configuration)!.set(TTL_PATH, savedTtl);
  });

  async function world(ttlSeconds = 10) {
    DI.get(Configuration)!.set(TTL_PATH, ttlSeconds);
    const identities = new CountingIdentityStore();
    const wire = new FakeWire();
    const bus = new ProcessBus(new FakeTransport(wire));
    await bus.live();
    const service = await tokenServiceOver<DbTokenService>({ identities, profiles: new NoTokenProfilesPolicy(), auditor: AuthnAudit.over([]), bus });
    const ctx = (): AuthnContext => clock.ctx({ purpose: 'request' });

    const owner = async (): Promise<IdentityRef> => {
      const ref = identities.add({ login: randomUUID() });
      await insertUserRow(ref.id);
      return ref;
    };
    const mint = async (of: IdentityRef, over: Partial<TokenCreateOptions> = {}) => {
      const r = await service.create(of, { name: 'cached', kind: 'pat', expiresAt: new Date(clock.now().getTime() + DAY), ...over } as TokenCreateOptions, ctx());
      assert.ok(r.ok, 'the token is minted');
      return r;
    };
    /** Validates and reports the statements and status reads it cost. */
    const validate = async (plaintext: string) => {
      recorder.reset();
      const statusBefore = identities.statusCalls;
      const result = await service.validate(plaintext, ctx());
      return { result, statements: [...recorder.statements], statusReads: identities.statusCalls - statusBefore };
    };

    return { identities, wire, bus, service, ctx, owner, mint, validate };
  }

  it('two validates within the ttl issue one token query, and the second reads neither the token nor the status', async () => {
    const w = await world();
    const t = await w.mint(await w.owner());

    const first = await w.validate(t.plaintext);
    assert.ok(first.result.ok);
    assert.strictEqual(first.statements.filter((s) => /rbac_access_tokens/i.test(s)).length, 1, first.statements.join('\n'));
    assert.strictEqual(first.statusReads, 1);

    const second = await w.validate(t.plaintext);
    assert.deepStrictEqual(second.result, first.result);
    assert.deepStrictEqual(second.statements, []);
    assert.strictEqual(second.statusReads, 0);
  });

  it('queries again once the ttl has passed', async () => {
    const w = await world();
    const t = await w.mint(await w.owner());
    assert.ok((await w.validate(t.plaintext)).result.ok);

    clock.tick(10 * SECOND - 1);
    assert.deepStrictEqual((await w.validate(t.plaintext)).statements, [], 'still cached just before the ttl');

    clock.tick(1);
    const after = await w.validate(t.plaintext);
    assert.ok(after.result.ok);
    assert.strictEqual(after.statements.length, 1);
    assert.strictEqual(after.statusReads, 1);
  });

  it('serves a cached validation for the longest ttlSeconds the schema takes, 300 s', async () => {
    const w = await world(300);
    const t = await w.mint(await w.owner());
    assert.ok((await w.validate(t.plaintext)).result.ok);

    clock.tick(300 * SECOND - 1);
    assert.deepStrictEqual((await w.validate(t.plaintext)).statements, [], 'still cached just before the ttl');
    clock.tick(1);
    assert.strictEqual((await w.validate(t.plaintext)).statements.length, 1, 'read again at the ttl');
  });

  it('fails revoked right after revoke, revokeById or revokeAllFor in the same process', async () => {
    const w = await world();
    const owner = await w.owner();
    const byOwner = await w.mint(owner);
    const byId = await w.mint(owner);
    const all = await w.mint(owner);
    for (const t of [byOwner, byId, all]) {
      assert.ok((await w.validate(t.plaintext)).result.ok, 'cached before the revoke');
    }

    assert.strictEqual(await w.service.revoke(owner, byOwner.token.id, w.ctx()), true);
    assert.deepStrictEqual((await w.validate(byOwner.plaintext)).result, { ok: false, reason: 'revoked' });

    assert.strictEqual(await w.service.revokeById(byId.token.id, w.ctx()), true);
    assert.deepStrictEqual((await w.validate(byId.plaintext)).result, { ok: false, reason: 'revoked' });

    assert.strictEqual(await w.service.revokeAllFor(owner, w.ctx()), 1);
    assert.deepStrictEqual((await w.validate(all.plaintext)).result, { ok: false, reason: 'revoked' });
  });

  it('publishes each revoke on the bus, so the caches of other services evict too', async () => {
    const w = await world();
    const owner = await w.owner();
    const a = await w.mint(owner);
    const b = await w.mint(owner);
    await w.mint(owner);
    const seen: string[] = [];
    w.bus.subscribe(({ tags }) => seen.push(...tags), () => undefined);

    await w.service.revoke(owner, a.token.id, w.ctx());
    await w.service.revokeById(b.token.id, w.ctx());
    await w.service.revokeAllFor(owner, w.ctx());

    assert.deepStrictEqual(seen, [
      `authn:token:${a.token.id}`,
      `authn:token:${b.token.id}`,
      `authn:identity:user:${owner.id}`,
    ]);
  });

  it("a published identity change evicts that owner's entries and keeps the others", async () => {
    const w = await world();
    const alice = await w.owner();
    const bob = await w.owner();
    const pat = await w.mint(alice);
    const agent = await w.mint(alice, { kind: 'agent', expiresAt: new Date(clock.now().getTime() + HOUR), scope: { agent: true } });
    const other = await w.mint(bob);
    for (const t of [pat, agent, other]) {
      assert.ok((await w.validate(t.plaintext)).result.ok);
    }

    await w.bus.publish([identityTag(alice)]);

    for (const t of [pat, agent]) {
      const again = await w.validate(t.plaintext);
      assert.ok(again.result.ok);
      assert.strictEqual(again.statements.length, 1, `the ${t.token.kind} token is read again`);
      assert.strictEqual(again.statusReads, 1);
    }
    assert.deepStrictEqual((await w.validate(other.plaintext)).statements, [], "another owner's token stays cached");
  });

  it('a published identity change makes a ban of the owner take effect at once', async () => {
    const w = await world();
    const owner = await w.owner();
    const t = await w.mint(owner);
    assert.ok((await w.validate(t.plaintext)).result.ok);

    w.identities.setStatus(owner, { banned: true });
    await w.bus.publish([identityTag(owner)]);

    assert.deepStrictEqual((await w.validate(t.plaintext)).result, { ok: false, reason: 'invalid_credentials' });
  });

  it('a published token change evicts that token', async () => {
    const w = await world();
    const owner = await w.owner();
    const a = await w.mint(owner);
    const b = await w.mint(owner);
    assert.ok((await w.validate(a.plaintext)).result.ok);
    assert.ok((await w.validate(b.plaintext)).result.ok);

    await w.bus.publish([credentialTag('token', a.token.id)]);

    assert.strictEqual((await w.validate(a.plaintext)).statements.length, 1);
    assert.deepStrictEqual((await w.validate(b.plaintext)).statements, []);
  });

  it('a miss reads the token and its owner in one statement that joins users, and the status apart', async () => {
    const w = await world();
    const owner = await w.owner();
    const t = await w.mint(owner);

    const miss = await w.validate(t.plaintext);
    assert.ok(miss.result.ok);
    assert.deepStrictEqual(miss.result.identity, owner);
    assert.strictEqual(miss.statements.length, 1, miss.statements.join('\n'));
    assert.match(miss.statements[0], /rbac_access_tokens/i);
    assert.match(miss.statements[0], /join/i);
    assert.match(miss.statements[0], /users/i);
    assert.strictEqual(miss.statusReads, 1);
  });

  it('an unknown token, or a token whose owner row is gone, fails invalid_credentials in one statement', async () => {
    const w = await world();
    const owner = await w.owner();
    const t = await w.mint(owner);

    const unknown = await w.validate(`spt_${'A'.repeat(43)}`);
    assert.deepStrictEqual(unknown.result, { ok: false, reason: 'invalid_credentials' });
    assert.strictEqual(unknown.statements.length, 1);

    await v3Connection().del().from('users').where({ Uuid: owner.id });
    const orphan = await w.validate(t.plaintext);
    assert.deepStrictEqual(orphan.result, { ok: false, reason: 'invalid_credentials' });
    assert.strictEqual(orphan.statements.length, 1);
    assert.strictEqual(orphan.statusReads, 0);
  });

  it('ttlSeconds 0 turns the cache off', async () => {
    const w = await world(0);
    const t = await w.mint(await w.owner());
    for (let i = 0; i < 3; i++) {
      const v = await w.validate(t.plaintext);
      assert.ok(v.result.ok);
      assert.strictEqual(v.statements.length, 1);
      assert.strictEqual(v.statusReads, 1);
    }
  });

  it('a cached token still expires at its expiresAt', async () => {
    const w = await world();
    const t = await w.mint(await w.owner(), { expiresAt: new Date(clock.now().getTime() + 5 * SECOND) });
    assert.ok((await w.validate(t.plaintext)).result.ok);

    clock.tick(5 * SECOND);
    assert.deepStrictEqual((await w.validate(t.plaintext)).result, { ok: false, reason: 'expired' });
  });

  /** Runs `meanwhile` while a validation of `plaintext` waits in its status read, after it read the row. */
  async function during(w: Awaited<ReturnType<typeof world>>, plaintext: string, meanwhile: () => unknown): Promise<void> {
    let release!: () => void;
    w.identities.gate = new Promise<void>((resolve) => (release = resolve));
    const racing = w.service.validate(plaintext, w.ctx());
    while (w.identities.statusCalls === 0) {
      await new Promise((resolve) => setImmediate(resolve));
    }
    await meanwhile();
    w.identities.gate = null;
    release();
    assert.ok((await racing).ok);
  }

  it('keeps no result of a validation that a revoke overtook', async () => {
    const w = await world();
    const owner = await w.owner();
    const t = await w.mint(owner);

    await during(w, t.plaintext, async () => assert.strictEqual(await w.service.revoke(owner, t.token.id, w.ctx()), true));

    assert.deepStrictEqual((await w.validate(t.plaintext)).result, { ok: false, reason: 'revoked' });
  });

  for (const [what, tag] of [
    ['the token', (t: { token: { id: string } }) => credentialTag('token', t.token.id)],
    ['its owner', (_t: unknown, owner: IdentityRef) => identityTag(owner)],
    ['every credential', () => ALL_CREDENTIALS_TAG],
  ] as const) {
    it(`a message of another process about ${what} drops the token, and a validation in flight then stores nothing`, async () => {
      const w = await world();
      const other = new ProcessBus(new FakeTransport(w.wire));
      await other.live();
      const owner = await w.owner();
      const t = await w.mint(owner);
      const publish = () => other.publish([tag(t, owner)]);

      await during(w, t.plaintext, publish);
      assert.strictEqual((await w.validate(t.plaintext)).statements.length, 1, 'the overtaken result was not stored');
      assert.deepStrictEqual((await w.validate(t.plaintext)).statements, [], 'a later one is');

      await publish();
      assert.strictEqual((await w.validate(t.plaintext)).statements.length, 1);
    });
  }

  it('forgets every token when messages of other processes may have been lost', async () => {
    const w = await world();
    const t = await w.mint(await w.owner());
    assert.ok((await w.validate(t.plaintext)).result.ok);

    w.wire.gaps.emit();

    assert.strictEqual((await w.validate(t.plaintext)).statements.length, 1);
  });

  it('a caller that changes the validation it got does not change what the next one gets', async () => {
    const w = await world();
    const t = await w.mint(await w.owner(), { roles: ['viewer'] });
    for (let i = 0; i < 2; i++) {
      const { result } = await w.validate(t.plaintext);
      assert.ok(result.ok);
      assert.deepStrictEqual(result.ceiling?.roles, ['viewer']);
      result.ceiling.roles.push('admin');
    }
  });

  it('asks the cache under the hash of a secret only', async () => {
    const w = await world();
    const t = await w.mint(await w.owner());
    const keys: string[] = [];
    const spy = sinon.stub(NamedCache.prototype, 'lookup').callsFake(async function (this: NamedCache, key: string, options) {
      keys.push(key);
      return spy.wrappedMethod.call(this, key, options);
    });
    try {
      assert.ok((await w.validate(t.plaintext)).result.ok);
    } finally {
      spy.restore();
    }
    assert.deepStrictEqual(keys, [createHash('sha256').update(t.plaintext).digest('hex')]);
  });

  it('refuses to start over a store outside the process', async () => {
    const STORE_PATH = ['cache', 'caches', 'authn-token', 'store'];
    DI.get(Configuration)!.set(STORE_PATH, 'TieredCacheStore');
    try {
      await assert.rejects(world(), /cache\.caches\.authn-token\.store is 'TieredCacheStore'/);
    } finally {
      DI.get(Configuration)!.set(STORE_PATH, 'MemoryCacheStore');
    }
  });

  it('reads the token once more after a touch, so the stamp is seen and it is not stamped again on every request', async () => {
    const w = await world();
    const t = await w.mint(await w.owner());
    assert.ok((await w.validate(t.plaintext)).result.ok);

    assert.strictEqual(await w.service.touch(t.token.id, w.ctx(), 60), true);
    const again = await w.validate(t.plaintext);
    assert.strictEqual(again.statements.length, 1);
    assert.ok(again.result.ok);
    assert.strictEqual(again.result.token.lastUsedAt?.getTime(), clock.now().getTime());
    assert.strictEqual(again.result.token.lastUsedIp, w.ctx().ip);
    assert.deepStrictEqual((await w.validate(t.plaintext)).statements, [], 'cached again');

    assert.strictEqual(await w.service.touch(t.token.id, w.ctx(), 60), false, 'another request wrote first');
    assert.strictEqual((await w.validate(t.plaintext)).statements.length, 1, 'read again all the same');
  });

  it('a rotation evicts the old secret from the cache at once, and the new one is read once and cached', async () => {
    const w = await world();
    const owner = await w.owner();
    const t = await w.mint(owner);
    assert.ok((await w.validate(t.plaintext)).result.ok);
    assert.deepStrictEqual((await w.validate(t.plaintext)).statements, [], 'cached');

    const r = await w.service.rotate(owner, t.token.id, w.ctx());
    assert.ok(r.ok);

    const old = await w.validate(t.plaintext);
    assert.deepStrictEqual(old.result, { ok: false, reason: 'invalid_credentials' });
    assert.strictEqual(old.statements.length, 1, 'one statement for a hash no row holds');

    const fresh = await w.validate(r.plaintext);
    assert.ok(fresh.result.ok);
    assert.strictEqual(fresh.statements.length, 1);
    assert.deepStrictEqual((await w.validate(r.plaintext)).statements, []);
  });

  it('a secret in grace is read in one statement, and cached no longer than the grace', async () => {
    const w = await world(100);
    const owner = await w.owner();
    const t = await w.mint(owner);
    const r = await w.service.rotate(owner, t.token.id, w.ctx(), { graceSeconds: 60 });
    assert.ok(r.ok);

    const first = await w.validate(t.plaintext);
    assert.ok(first.result.ok);
    assert.strictEqual(first.statements.filter((s) => /rbac_access_tokens/i.test(s)).length, 1, first.statements.join('\n'));
    assert.deepStrictEqual((await w.validate(t.plaintext)).statements, [], 'cached');

    clock.tick(60 * SECOND - 1);
    assert.ok((await w.validate(t.plaintext)).result.ok, 'cached one millisecond before the grace ends');
    clock.tick(1);
    assert.deepStrictEqual((await w.validate(t.plaintext)).result, { ok: false, reason: 'invalid_credentials' });
    assert.ok((await w.validate(r.plaintext)).result.ok, 'the new secret is not tied to the grace');
  });

  it('publishes a revokeByPlaintext on the bus, and a second service on the bus drops its cached secret', async () => {
    const w = await world();
    const other = await tokenServiceOver<DbTokenService>({ identities: w.identities, profiles: new NoTokenProfilesPolicy(), auditor: AuthnAudit.over([]), bus: w.bus });
    const owner = await w.owner();
    const t = await w.mint(owner);
    assert.ok((await other.validate(t.plaintext, w.ctx())).ok, 'cached by the other service');
    assert.ok((await w.validate(t.plaintext)).result.ok, 'cached by the revoking service');
    const seen: string[] = [];
    w.bus.subscribe(({ tags }) => seen.push(...tags), () => undefined);

    assert.strictEqual(await w.service.revokeByPlaintext(t.plaintext, w.ctx()), true);
    assert.strictEqual(await w.service.revokeByPlaintext(t.plaintext, w.ctx()), false);
    assert.strictEqual(await w.service.revokeByPlaintext('spt_unknown', w.ctx()), false);

    assert.deepStrictEqual(seen, [credentialTag('token', t.token.id)], 'one message, for the revocation only');
    assert.deepStrictEqual((await w.validate(t.plaintext)).result, { ok: false, reason: 'revoked' });
    assert.deepStrictEqual(await other.validate(t.plaintext, w.ctx()), { ok: false, reason: 'revoked' });
  });

  it('publishes each rotation and update on the bus', async () => {
    const w = await world();
    const owner = await w.owner();
    const t = await w.mint(owner);
    const seen: string[] = [];
    w.bus.subscribe(({ tags }) => seen.push(...tags), () => undefined);

    assert.ok((await w.service.rotate(owner, t.token.id, w.ctx(), { graceSeconds: 30 })).ok);
    assert.ok((await w.service.update(owner, t.token.id, { name: 'renamed' }, w.ctx())).ok);
    assert.deepStrictEqual((await w.service.rotate({ type: 'user', id: randomUUID() }, t.token.id, w.ctx())).ok, false);

    assert.deepStrictEqual(seen, [credentialTag('token', t.token.id), credentialTag('token', t.token.id)]);
  });

  it('a second service on the same bus drops its cached secret when the first rotates or updates the token', async () => {
    const w = await world();
    const other = await tokenServiceOver<DbTokenService>({ identities: w.identities, profiles: new NoTokenProfilesPolicy(), auditor: AuthnAudit.over([]), bus: w.bus });
    const owner = await w.owner();
    const t = await w.mint(owner, { roles: ['editor', 'viewer'] });
    const ok = async (plaintext: string) => other.validate(plaintext, w.ctx());
    const warm = await ok(t.plaintext);
    assert.ok(warm.ok);

    assert.ok((await w.service.update(owner, t.token.id, { roles: ['viewer'] }, w.ctx())).ok);
    const narrowed = await ok(t.plaintext);
    assert.ok(narrowed.ok);
    assert.deepStrictEqual(narrowed.ceiling?.roles, ['viewer']);

    const r = await w.service.rotate(owner, t.token.id, w.ctx());
    assert.ok(r.ok);
    assert.deepStrictEqual(await ok(t.plaintext), { ok: false, reason: 'invalid_credentials' });
    assert.ok((await ok(r.plaintext)).ok);
  });
});

function gate(): { readonly passed: Promise<void>; open(): void } {
  let open!: () => void;
  const passed = new Promise<void>((resolve) => (open = resolve));
  return { passed, open };
}

/** The store of another cache, which takes no bump before `gate` opens. */
@NewInstance()
@Injectable(CacheStore)
class HeldBumpStore extends MemoryCacheStore {
  public static gate = Promise.resolve();

  public override async bump(tags: readonly string[]): Promise<void> {
    await HeldBumpStore.gate;
    await super.bump(tags);
  }
}

describe('DbTokenService revocation inside an application transaction', function () {
  this.timeout(30000);

  let dir = '';
  let clock: FakeClock;

  before(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spinajs-token-revoke-'));
    // A file, not :memory:: a read from outside the open transaction runs on a read-only handle and sees only
    // committed rows, as another process would.
    V3DbConfiguration.Filename = path.join(dir, 'revoke.sqlite');
    await bootV3Db();
  });

  after(async () => {
    await shutdownV3Db();
    V3DbConfiguration.Filename = ':memory:';
    fs.rmSync(dir, { recursive: true, force: true });
  });

  beforeEach(() => {
    clock = new FakeClock();
    clock.install();
  });

  afterEach(() => clock.uninstall());

  /** `here` revokes; `there` stands for another process with its own bus and cache. */
  async function processes() {
    const identities = new FakeIdentityStore();
    const wire = new FakeWire();
    const hereBus = new ProcessBus(new FakeTransport(wire));
    const thereBus = new ProcessBus(new FakeTransport(wire));
    await Promise.all([hereBus.live(), thereBus.live()]);
    const over = (bus: ProcessBus) => tokenServiceOver<DbTokenService>({ identities, profiles: new NoTokenProfilesPolicy(), auditor: AuthnAudit.over([]), bus });
    const [here, there] = [await over(hereBus), await over(thereBus)];
    const ctx = (): AuthnContext => clock.ctx({ purpose: 'request' });
    const owner = identities.add({ login: randomUUID() });
    await insertUserRow(owner.id);
    const t = await here.create(owner, { name: 'revoked', kind: 'pat', expiresAt: new Date(clock.now().getTime() + DAY) }, ctx());
    assert.ok(t.ok);
    /** Each side's verdict, validated from outside the transaction, as another request would. */
    const verdicts = async () => Promise.all([here, there].map(async (s) => s.validate(t.plaintext, ctx()).then((v) => (v.ok ? 'ok' : v.reason))));
    assert.deepStrictEqual(await verdicts(), ['ok', 'ok'], 'cached on both sides');
    const revoke = () => here.revoke(owner, t.token.id, ctx());
    const revokeIn = (body: () => Promise<void>) => v3Connection().transaction(async () => {
      assert.strictEqual(await revoke(), true);
      await body();
    });
    return { here, owner, ctx, wire, hereBus, sent: () => wire.sent.flatMap(({ tags }) => tags), tag: credentialTag('token', t.token.id), verdicts, revoke, revokeIn };
  }

  it('is refused on both sides after the commit, though both validated again before it', async () => {
    const p = await processes();
    const revoked = gate();
    const commit = gate();
    const tx = p.revokeIn(async () => {
      revoked.open();
      await commit.passed;
    });
    await Promise.race([revoked.passed, tx]);

    assert.deepStrictEqual(await p.verdicts(), ['ok', 'ok'], 'not yet committed');
    commit.open();
    await tx;

    assert.deepStrictEqual(await p.verdicts(), ['revoked', 'revoked']);
    assert.deepStrictEqual(p.sent(), [p.tag]);
  });

  it('publishes nothing when the transaction rolls back, also from a nested one whose outer transaction rolls back', async () => {
    const p = await processes();
    const revoked = gate();
    const rollback = gate();
    const tx = p.revokeIn(async () => {
      revoked.open();
      await rollback.passed;
      throw new Error('roll back');
    });
    await Promise.race([revoked.passed, tx]);
    assert.deepStrictEqual(await p.verdicts(), ['ok', 'ok'], 'before the rollback');
    rollback.open();
    await assert.rejects(tx, /roll back/);

    const nested = v3Connection().transaction(async () => {
      await p.revokeIn(() => Promise.resolve());
      throw new Error('outer rolls back');
    });
    await assert.rejects(nested, /outer rolls back/);

    assert.deepStrictEqual(p.sent(), []);
    assert.deepStrictEqual(await p.verdicts(), ['ok', 'ok']);
  });

  it('publishes a revocation that runs after its transaction ended, from a promise the transaction started', async () => {
    const p = await processes();
    const ended = gate();
    let late: Promise<boolean> | undefined;
    await v3Connection().transaction(async () => {
      late = ended.passed.then(p.revoke);
    });
    ended.open();
    assert.strictEqual(await late, true);

    assert.deepStrictEqual(p.sent(), [p.tag]);
    assert.deepStrictEqual(await p.verdicts(), ['revoked', 'revoked']);
  });

  it('keeps a committed revocation when the publish fails: refused here, and there once its cache lifetime ends', async () => {
    const p = await processes();
    p.wire.down = true;

    await p.revokeIn(() => Promise.resolve());

    assert.deepStrictEqual(await p.verdicts(), ['revoked', 'ok']);
    clock.tick(10 * SECOND);
    assert.deepStrictEqual(await p.verdicts(), ['revoked', 'revoked']);
  });

  it('refuses the token here after a revocation that runs once the bus is disposed', async () => {
    const p = await processes();
    await p.hereBus.dispose();

    assert.strictEqual(await p.revoke(), true);

    assert.deepStrictEqual(await p.verdicts(), ['revoked', 'ok']);
    assert.deepStrictEqual(p.sent(), []);
  });

  it('is refused on both sides while the store of another cache hangs', async () => {
    const configuration = DI.get(Configuration)!;
    const caches = configuration.get<Record<string, object>>('cache.caches');
    const slow = gate();
    HeldBumpStore.gate = slow.passed;
    configuration.set(['cache', 'caches'], { ...caches, slow: { ...caches['authn-token'], store: HeldBumpStore.name } });
    try {
      const p = await processes();

      const revoking = p.revoke();
      while (p.sent().length === 0) await new Promise(setImmediate);

      assert.deepStrictEqual(await p.verdicts(), ['revoked', 'revoked']);
      slow.open();
      assert.strictEqual(await revoking, true);
    } finally {
      configuration.set(['cache', 'caches'], caches);
    }
  });

  it('refuses the token here before the bus has delivered anything', async () => {
    const p = await processes();
    const publishing = gate();
    const slow = gate();
    p.hereBus.publish = () => {
      publishing.open();
      return slow.passed;
    };

    const revoking = p.revoke();
    await publishing.passed;

    assert.deepStrictEqual(await p.verdicts(), ['revoked', 'ok']);
    slow.open();
    assert.strictEqual(await revoking, true);
  });
});
