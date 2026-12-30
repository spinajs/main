import 'mocha';
import { expect } from 'chai';
import type { CredentialChange, IdentityRef, KeyRecord } from '@spinajs/authn/contracts';
import { CachedKeyStore, MemoryKeyStore } from '@spinajs/authn-keys';
import { TokenValidationCache } from '@spinajs/authn-token';
import type { ValidatedToken } from '@spinajs/authn-token';
import type { BusEnvelope } from '@spinajs/message-bus';
import { FakeTransport, FakeWire } from '@spinajs/message-bus/testing';
import { Node, TransactionTransport, pair } from './support/node.js';

const DAY = 24 * 3600 * 1000;
const CACHE = { ttlSeconds: 10, maxEntries: 100 };
const ALICE: IdentityRef = { type: 'user', id: 'alice' };

const VALIDATION: ValidatedToken = {
  ok: true,
  method: 'token',
  identity: ALICE,
  token: { id: 't-1', owner: ALICE, name: 'ci', kind: 'pat', createdAt: new Date(0), expiresAt: new Date(Date.now() + DAY) },
};

const KEY: KeyRecord = {
  alg: 'EdDSA',
  jwk: { kty: 'OKP', crv: 'Ed25519', x: '11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo' },
  kid: 'k-1',
  owner: { type: 'service', id: 'svc' },
  thumbprint: 'tp-1',
  createdAt: new Date(0),
};

const TOKEN_CHANGES: readonly CredentialChange[] = [
  { kind: 'token', id: 't-1' },
  { kind: 'identity', identity: ALICE },
];

async function until(done: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !done(); i++) await new Promise((resolve) => setTimeout(resolve, 5));
  expect(done(), 'condition never became true').to.eq(true);
}

/** Every attempt to listen fails until the test opens it. */
class ClosedTransport extends FakeTransport {
  public open = false;

  public override listen(receive: (message: BusEnvelope) => void, gap: () => void): Promise<() => void> {
    return this.open ? super.listen(receive, gap) : Promise.reject(new Error('not started'));
  }
}

/** A log as a polling transport tails it: a message reaches the processes that listen at the next poll, once. */
class PolledTransport extends FakeTransport {
  private readonly unread: BusEnvelope[] = [];

  public override async send(message: BusEnvelope): Promise<void> {
    this.unread.push(message);
  }

  public async poll(): Promise<void> {
    for (const message of this.unread.splice(0)) await super.send(message);
  }
}

/** A process whose first subscription goes live only when the test calls goLive; no attempt fails meanwhile. */
function starting(wire: FakeWire): { readonly node: Node; readonly goLive: () => void } {
  const live = Promise.withResolvers<void>();
  class StartingTransport extends FakeTransport {
    public override async listen(receive: (message: BusEnvelope) => void, gap: () => void): Promise<() => void> {
      await live.promise;
      return super.listen(receive, gap);
    }
  }
  return { node: new Node(new StartingTransport(wire)), goLive: live.resolve };
}

describe("authn's credential caches on two processes", () => {
  const nodes: Node[] = [];

  async function processes(): Promise<readonly [Node, Node]> {
    const both = await pair(new FakeWire());
    nodes.push(...both);
    return both;
  }

  afterEach(async () => {
    for (const node of nodes.splice(0)) await node.dispose();
  });

  const fill = (cache: TokenValidationCache): void => cache.set('hash-1', VALIDATION, Date.now() + DAY, cache.mark());
  const cached = (cache: TokenValidationCache): ValidatedToken | undefined => cache.get('hash-1', Date.now());

  for (const change of TOKEN_CHANGES) {
    it(`the ${change.kind} change published on one process empties the token validation cache of the other`, async () => {
      const [a, b] = await processes();
      const here = new TokenValidationCache(CACHE, a);
      const there = new TokenValidationCache(CACHE, b);
      fill(here);
      fill(there);
      expect(cached(there)).to.eq(VALIDATION);

      await a.publish(change);

      expect([cached(here), cached(there)]).to.deep.eq([undefined, undefined]);
      here.dispose();
      there.dispose();
    });
  }

  it('a check cached again inside the transaction of the publisher is gone after the commit', async () => {
    const transport = new TransactionTransport(new FakeWire());
    const node = new Node(transport);
    nodes.push(node);
    await node.ready();
    const tokens = new TokenValidationCache(CACHE, node);

    await node.publish({ kind: 'token', id: 't-1' });
    fill(tokens);
    expect(cached(tokens)).to.eq(VALIDATION);
    await transport.commit();

    expect(cached(tokens)).to.eq(undefined);
    tokens.dispose();
  });

  it('a validation in flight on one process when the change arrives from the other stores nothing', async () => {
    const [a, b] = await processes();
    const there = new TokenValidationCache(CACHE, b);
    // b read the token rows before the revocation reached it.
    const since = there.mark();

    await a.publish({ kind: 'token', id: 't-1' });
    there.set('hash-1', VALIDATION, Date.now() + DAY, since);

    expect(cached(there)).to.eq(undefined);
    there.dispose();
  });

  it('a key revoked on one process is read again from the store on the other, and found revoked', async () => {
    const [a, b] = await processes();
    const shared = new MemoryKeyStore();
    const here = new CachedKeyStore(shared, CACHE, a);
    const there = new CachedKeyStore(shared, CACHE, b);
    await here.insert(KEY);
    expect((await there.get(KEY.kid))?.revokedAt).to.eq(undefined);

    await here.revoke(KEY.owner, KEY.kid, new Date(1000));
    expect((await there.get(KEY.kid))?.revokedAt, 'served from the cache of the other process until a change arrives').to.eq(undefined);
    // What DefaultKeyRegistry.changed publishes after the store revoked the key.
    await a.publish({ kind: 'key', id: KEY.kid });

    expect((await there.get(KEY.kid))?.revokedAt).to.deep.eq(new Date(1000));
    await here.dispose();
    await there.dispose();
  });

  for (const polled of [false, true]) {
    it(`a check cached while the first subscription is not live is dropped when it goes live, with no failed attempt (${polled ? 'a polled log' : 'pub/sub'})`, async () => {
      const wire = new FakeWire();
      const transport = polled ? new PolledTransport(wire) : new FakeTransport(wire);
      const other = new Node(transport);
      nodes.push(other);
      await other.ready();
      // This process starts: its bus does not listen yet, and its credential caches serve the first requests meanwhile.
      const { node: first, goLive } = starting(wire);
      const tokens = new TokenValidationCache(CACHE, first);
      const inner = new MemoryKeyStore();
      await inner.insert(KEY);
      const keys = new CachedKeyStore(inner, CACHE, first);
      fill(tokens);
      await keys.get(KEY.kid);

      // Revoked on the other process in that window: the processes that listen hear it, this one cannot.
      await inner.revoke(KEY.owner, KEY.kid, new Date(1000));
      await other.publish({ kind: 'token', id: 't-1' });
      await other.publish({ kind: 'key', id: KEY.kid });
      if (transport instanceof PolledTransport) await transport.poll();
      expect([first.heard, cached(tokens), (await keys.get(KEY.kid))?.revokedAt]).to.deep.eq([[], VALIDATION, undefined]);

      goLive();
      nodes.push(first);
      await first.ready();

      expect(first.heard).to.deep.eq([{ kind: 'all' }]);
      expect(cached(tokens), 'the next validation of t-1 reads the token store').to.eq(undefined);
      expect((await keys.get(KEY.kid))?.revokedAt).to.deep.eq(new Date(1000));
      tokens.dispose();
      await keys.dispose();
    });
  }

  it('a process that could not listen empties both credential caches once it can', async () => {
    const transport = new ClosedTransport(new FakeWire());
    const late = new Node(transport);
    nodes.push(late);
    const tokens = new TokenValidationCache(CACHE, late);
    const inner = new MemoryKeyStore();
    await inner.insert(KEY);
    const keys = new CachedKeyStore(inner, CACHE, late);
    fill(tokens);
    await keys.get(KEY.kid);
    // Revoked while this process could not hear it: the change is never delivered here.
    await inner.revoke(KEY.owner, KEY.kid, new Date(1000));
    expect((await keys.get(KEY.kid))?.revokedAt, 'served from the cache').to.eq(undefined);

    transport.open = true;
    await until(() => late.heard.length > 0);

    expect(late.heard).to.deep.eq([{ kind: 'all' }]);
    expect(cached(tokens)).to.eq(undefined);
    expect((await keys.get(KEY.kid))?.revokedAt).to.deep.eq(new Date(1000));
    tokens.dispose();
    await keys.dispose();
  });

  it('a gap of the message bus empties both credential caches of the process', async () => {
    const wire = new FakeWire();
    const both = await pair(wire);
    nodes.push(...both);
    const [, b] = both;
    const tokens = new TokenValidationCache(CACHE, b);
    const inner = new MemoryKeyStore();
    await inner.insert(KEY);
    const keys = new CachedKeyStore(inner, CACHE, b);
    fill(tokens);
    await keys.get(KEY.kid);
    await inner.revoke(KEY.owner, KEY.kid, new Date(1000));

    wire.gaps.emit();

    expect(cached(tokens)).to.eq(undefined);
    expect((await keys.get(KEY.kid))?.revokedAt).to.deep.eq(new Date(1000));
    tokens.dispose();
    await keys.dispose();
  });
});
