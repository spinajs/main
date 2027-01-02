import 'mocha';
import assert from 'node:assert/strict';

import { DbRecoveryCodeStore } from '@spinajs/authn-orm';
import { PasskeyChallengesFull, PasskeyService, RecoveryCodeStore } from '@spinajs/authn/contracts';
import { InvalidArgument } from '@spinajs/exceptions';
import { randomToken } from '@spinajs/util/crypto';

import { WebAuthnCredentialExists, WebAuthnCredentialStore } from '../src/contracts.js';
import type { WebAuthnCredential } from '../src/contracts.js';
import { WebAuthnChallengeStore } from '../src/challenge.js';
import type { WebAuthnChallenge } from '../src/challenge.js';
import { MemoryWebAuthnChallengeStore, MemoryWebAuthnCredentialStore } from '../src/store/index.js';
import { DbWebAuthnChallengeStore, DbWebAuthnCredentialStore } from '../src/db.js';
import '../src/service/index.js';
import { bootDb } from './support/db.js';
import type { TestDb } from './support/db.js';
import { ALICE, BOB, START } from './support/fixtures.js';

interface StoreKind {
  readonly name: string;
  before?(): Promise<void>;
  after?(): Promise<void>;
  credentials(): Promise<WebAuthnCredentialStore>;
  challenges(): Promise<WebAuthnChallengeStore>;
}

let sqlite: TestDb | undefined;

const KINDS: StoreKind[] = [
  {
    name: 'memory',
    credentials: async () => new MemoryWebAuthnCredentialStore(),
    challenges: async () => new MemoryWebAuthnChallengeStore(),
  },
  {
    name: 'ORM (sqlite)',
    before: async () => {
      sqlite = await bootDb();
    },
    after: async () => {
      await sqlite?.dispose();
    },
    credentials: async () => {
      await sqlite!.clear();
      return sqlite!.container.resolve(DbWebAuthnCredentialStore);
    },
    challenges: async () => {
      await sqlite!.clear();
      return sqlite!.container.resolve(DbWebAuthnChallengeStore);
    },
  },
];

const credential = (over: Partial<WebAuthnCredential> = {}): WebAuthnCredential => ({
  credentialId: 'Y3JlZC0x',
  identity: ALICE,
  publicKey: new Uint8Array([0xa4, 1, 1, 3, 0x27, 0x20, 6, 0x21, 0x58, 0x20, ...new Array<number>(32).fill(7)]),
  counter: 0,
  transports: ['internal', 'hybrid'],
  aaguid: '6b69742d-736f-6674-2d61-757468656e00',
  name: 'Laptop',
  createdAt: new Date('2026-10-21T10:00:00.000Z'),
  ...over,
});

const challenge = (over: Partial<WebAuthnChallenge> = {}): WebAuthnChallenge => ({ id: randomToken(16), challenge: randomToken(32), purpose: 'login', expiresAt: new Date(START.getTime() + 300_000), ...over });

for (const kind of KINDS)
  describe(`credential and challenge stores: ${kind.name}`, function () {
    this.timeout(30000);

    before(async () => {
      await kind.before?.();
    });

    after(async () => {
      await kind.after?.();
    });

    describe('WebAuthnCredentialStore', () => {
      let store: WebAuthnCredentialStore;

      beforeEach(async () => {
        store = await kind.credentials();
      });

      it('add and get round-trip every field', async () => {
        const c = credential();
        await store.add(c);
        const got = await store.get(c.credentialId);
        assert.ok(got);
        assert.deepStrictEqual({ ...got, publicKey: [...got.publicKey], transports: [...(got.transports ?? [])], identity: { ...got.identity } }, { ...c, publicKey: [...c.publicKey], transports: [...c.transports!], identity: { ...c.identity } });
      });

      it('get is null for an unknown credential id', async () => {
        assert.strictEqual(await store.get('bm9uZQ'), null);
      });

      it('add refuses a credential id that is taken, by any identity', async () => {
        await store.add(credential());
        await assert.rejects(store.add(credential({ identity: BOB, name: 'Other' })), WebAuthnCredentialExists);
        assert.deepStrictEqual((await store.get('Y3JlZC0x'))?.identity, ALICE);
      });

      it('advance with the wrong expected counter is false and changes nothing', async () => {
        await store.add(credential({ counter: 5 }));
        const at = new Date('2026-10-21T11:00:00.000Z');
        assert.strictEqual(await store.advance('Y3JlZC0x', 4, 6, at), false);
        assert.strictEqual(await store.advance('Y3JlZC0x', 6, 7, at), false);
        const got = await store.get('Y3JlZC0x');
        assert.strictEqual(got?.counter, 5);
        assert.strictEqual(got?.lastUsedAt, undefined);
      });

      it('advance with the expected counter moves it once and records the use', async () => {
        await store.add(credential({ counter: 5 }));
        const at = new Date('2026-10-21T11:00:00.000Z');
        assert.strictEqual(await store.advance('Y3JlZC0x', 5, 6, at), true);
        assert.strictEqual(await store.advance('Y3JlZC0x', 5, 6, at), false, 'a second advance from the same counter');
        const got = await store.get('Y3JlZC0x');
        assert.strictEqual(got?.counter, 6);
        assert.strictEqual(got?.lastUsedAt?.toISOString(), at.toISOString());
      });

      it('add and advance refuse a date that is no date', async () => {
        await assert.rejects(store.add(credential({ createdAt: new Date(NaN) })), InvalidArgument);
        await store.add(credential({ counter: 5 }));
        await assert.rejects(store.advance('Y3JlZC0x', 5, 6, new Date(NaN)), InvalidArgument);
        assert.strictEqual((await store.get('Y3JlZC0x'))?.counter, 5);
      });

      it('advance of an unknown credential is false', async () => {
        assert.strictEqual(await store.advance('bm9uZQ', 0, 1, START), false);
      });

      it('listFor isolates identities', async () => {
        await store.add(credential({ credentialId: 'YWxpY2UtMQ', createdAt: new Date('2026-10-21T10:00:00.000Z') }));
        await store.add(credential({ credentialId: 'YWxpY2UtMg', createdAt: new Date('2026-10-21T10:05:00.000Z') }));
        await store.add(credential({ credentialId: 'Ym9iLTE', identity: BOB }));
        assert.deepStrictEqual(
          (await store.listFor(ALICE)).map((c) => c.credentialId),
          ['YWxpY2UtMQ', 'YWxpY2UtMg'],
        );
        assert.deepStrictEqual(
          (await store.listFor(BOB)).map((c) => c.credentialId),
          ['Ym9iLTE'],
        );
        assert.deepStrictEqual(await store.listFor({ type: 'user', id: 'nobody' }), []);
      });

      it('remove takes only a credential of the identity', async () => {
        await store.add(credential());
        assert.strictEqual(await store.remove(BOB, 'Y3JlZC0x'), false);
        assert.ok(await store.get('Y3JlZC0x'));
        assert.strictEqual(await store.remove(ALICE, 'Y3JlZC0x'), true);
        assert.strictEqual(await store.get('Y3JlZC0x'), null);
        assert.strictEqual(await store.remove(ALICE, 'Y3JlZC0x'), false);
      });

      it('a returned credential does not change the stored one', async () => {
        await store.add(credential());
        const got = (await store.get('Y3JlZC0x'))!;
        got.publicKey[0] = 0;
        got.createdAt.setTime(0);
        const again = (await store.get('Y3JlZC0x'))!;
        assert.strictEqual(again.publicKey[0], 0xa4);
        assert.strictEqual(again.createdAt.toISOString(), '2026-10-21T10:00:00.000Z');
      });
    });

    describe('WebAuthnChallengeStore', () => {
      let store: WebAuthnChallengeStore;

      beforeEach(async () => {
        store = await kind.challenges();
      });

      it('take gives a challenge once', async () => {
        const c = challenge({ purpose: 'register', identity: ALICE });
        await store.put(c);
        const taken = await store.take(c.id, START);
        assert.ok(taken);
        assert.deepStrictEqual({ ...taken, identity: { ...taken.identity }, expiresAt: taken.expiresAt.toISOString() }, { ...c, identity: { ...c.identity }, expiresAt: c.expiresAt.toISOString() });
        assert.strictEqual(await store.take(c.id, START), null);
      });

      it('a login challenge has no identity', async () => {
        const c = challenge();
        await store.put(c);
        const taken = await store.take(c.id, START);
        assert.strictEqual(taken?.purpose, 'login');
        assert.strictEqual(taken?.identity, undefined);
      });

      it('take is null for an expired challenge', async () => {
        const c = challenge();
        await store.put(c);
        assert.strictEqual(await store.take(c.id, new Date(START.getTime() + 301_000)), null);
      });

      it('take at a time that is no date gives nothing and uses the challenge up', async () => {
        const c = challenge();
        await store.put(c);
        assert.strictEqual(await store.take(c.id, new Date(NaN)), null);
        assert.strictEqual(await store.take(c.id, START), null);
      });

      it('refuses a put at the row cap and frees a slot when a challenge is taken', async () => {
        const now = new Date();
        const expiresAt = new Date(now.getTime() + 300_000);
        const [a, b, c] = [challenge({ expiresAt }), challenge({ expiresAt }), challenge({ expiresAt })];
        await store.put(a, 2);
        await store.put(b, 2);
        await assert.rejects(store.put(c, 2), PasskeyChallengesFull);
        assert.ok(await store.take(a.id, now));
        await store.put(c, 2);
      });

      it('takes no cap unless one is given', async () => {
        for (let i = 0; i < 5; i++) await store.put(challenge());
      });

      it('take is null for an unknown id', async () => {
        assert.strictEqual(await store.take('bm9uZQ', START), null);
      });
    });
  });

describe('@spinajs/authn-webauthn/db', function () {
  this.timeout(60000);

  it('brings the recovery code store of authn-orm', async () => {
    const db = await bootDb();
    try {
      assert.ok((await db.container.resolve(RecoveryCodeStore)) instanceof DbRecoveryCodeStore);
    } finally {
      await db.dispose();
    }
  });
});

describe('authn_webauthn_credential rows', function () {
  this.timeout(30000);
  let db: TestDb;
  let store: WebAuthnCredentialStore;

  before(async () => {
    db = await bootDb();
    store = await db.container.resolve(WebAuthnCredentialStore);
  });

  beforeEach(async () => {
    await db.clear();
  });

  after(async () => {
    await db.dispose();
  });

  it('hold the transports as JSON text and NULL for what a credential leaves out', async () => {
    await store.add(credential());
    await store.add(credential({ credentialId: 'Y3JlZC0y', transports: undefined, aaguid: undefined, name: undefined }));
    assert.deepStrictEqual(await db.driver.select().from('authn_webauthn_credential').columns(['transports', 'aaguid', 'name', 'last_used_at']).orderBy('credential_id').asRaw(), [
      { transports: '["internal","hybrid"]', aaguid: '6b69742d-736f-6674-2d61-757468656e00', name: 'Laptop', last_used_at: null },
      { transports: null, aaguid: null, name: null, last_used_at: null },
    ]);
    const bare = await store.get('Y3JlZC0y');
    assert.ok(bare);
    for (const field of ['transports', 'aaguid', 'name', 'lastUsedAt']) assert.ok(!(field in bare), field);
  });

  it('are where a service of an app that imports /db keeps its challenges', async () => {
    const service = await db.container.resolve(PasskeyService);
    const { challengeId } = await service.registrationOptions(ALICE, { now: new Date(), purpose: 'request' });
    assert.deepStrictEqual(await db.driver.select().from('authn_webauthn_challenge').columns(['id', 'purpose']).asRaw(), [{ id: challengeId, purpose: 'register' }]);
  });

  it('of expired challenges are purged, and a purge at no valid time refuses', async () => {
    const challenges = await db.container.resolve(DbWebAuthnChallengeStore);
    await challenges.put(challenge());
    const live = challenge({ expiresAt: new Date(START.getTime() + 600_000) });
    await challenges.put(live);
    await assert.rejects(challenges.purge(new Date(NaN)), InvalidArgument);
    assert.strictEqual(await challenges.purge(new Date(START.getTime() + 300_000)), 1);
    assert.ok(await challenges.take(live.id, START));
  });

  it('with a counter that is no integer are refused', async () => {
    await store.add(credential());
    await db.driver.update().in('authn_webauthn_credential').update({ counter: 'x' }).where(true);
    await assert.rejects(store.get('Y3JlZC0x'));
  });
});
