import { runProviderTokenStoreConformance } from '@spinajs/authn-testing';
import type { IdentityRef, ProviderTokenRecord } from '@spinajs/authn/contracts';
import { InvalidArgument, InvalidOption } from '@spinajs/exceptions';
import type { Log } from '@spinajs/log';
import { QueryContext } from '@spinajs/orm';
import { expect } from 'chai';
import 'mocha';

import { DbProviderTokenStore } from '../src/index.js';
import { DB_KINDS, TestDb, bootDb, rawQuery } from './support/db.js';

const KEY = '7'.repeat(64);
const ALICE: IdentityRef = { type: 'user', id: '0b6a3c1e-8a55-4c41-9f0e-4b1d2a7c9e10' };
const BOB: IdentityRef = { type: 'user', id: '5d0f7a92-1c3b-4e68-8f27-90a1b2c3d4e5' };
const config = (secret: string | null, previous: string[] = []) => ({ authn: { providerTokens: { encryptionKey: { secret, previous } } } });

/** Exposes the store's logger, so a test can see what the store warns. */
class ObservedProviderTokenStore extends DbProviderTokenStore {
  public get log(): Log {
    return this.Log;
  }
}

async function errorOf(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
  } catch (e) {
    return e;
  }
  return undefined;
}

for (const kind of DB_KINDS) {
  describe(`DbProviderTokenStore conformance (${kind})`, function () {
    this.timeout(60000);
    let db: TestDb;
    before(async function () {
      db = await bootDb(this, kind, 'ptok_conf', { config: config(KEY) });
    });
    after(async () => db?.dispose());

    runProviderTokenStoreConformance(
      `provider token store conformance (${kind})`,
      async () => {
        await rawQuery(db.driver, 'DELETE FROM authn_provider_token', [], QueryContext.Delete);
        return db.container.resolve(DbProviderTokenStore);
      },
      { timeoutMs: 30000 },
    );
  });

  describe(`DbProviderTokenStore at rest (${kind})`, function () {
    this.timeout(60000);
    let db: TestDb;
    before(async function () {
      db = await bootDb(this, kind, 'ptok_rest', { config: config(KEY) });
    });
    after(async () => db?.dispose());
    beforeEach(async () => {
      await rawQuery(db.driver, 'DELETE FROM authn_provider_token', [], QueryContext.Delete);
    });

    const write = { identity: ALICE, provider: 'corp', subject: 'tid:oid', accessToken: 'AT-plain-value', accessTokenExpiresAt: new Date('2026-12-19T11:00:00Z'), refreshToken: 'RT-plain-value', scopes: ['files.read'] };

    it('stores neither token in plain text', async () => {
      await db.container.resolve(DbProviderTokenStore).save(write);
      const rows = (await rawQuery(db.driver, 'SELECT * FROM authn_provider_token')) as Record<string, unknown>[];
      expect(rows).to.have.length(1);
      expect(JSON.stringify(rows)).not.to.match(/AT-plain-value|RT-plain-value/);
      expect(rows[0].access_enc).to.match(/^v1\./);
      expect(rows[0].refresh_enc).to.match(/^v1\./);
      expect(rows[0].scopes).to.eq('files.read');
    });

    it('a new row starts at a random version within a 32-bit column, also after remove', async () => {
      const store = db.container.resolve(DbProviderTokenStore);
      const versions: number[] = [];
      for (let i = 0; i < 4; i++) {
        versions.push((await store.save(write)).version);
        await store.remove(ALICE, 'corp');
      }
      for (const v of versions) {
        expect(Number.isInteger(v) && v >= 1 && v <= 2 ** 30, String(v)).to.eq(true);
      }
      expect(new Set(versions).size).to.eq(versions.length);
    });

    it('a cipher text copied into another row reads as no token', async () => {
      const store = db.container.resolve(DbProviderTokenStore);
      await store.save(write);
      await store.save({ ...write, provider: 'google', subject: 'g', refreshToken: 'other' });
      await rawQuery(db.driver, "UPDATE authn_provider_token SET refresh_enc = (SELECT refresh_enc FROM authn_provider_token WHERE provider = 'corp') WHERE provider = 'google'", [], QueryContext.Update);
      const got = await store.get(ALICE, 'google');
      expect(got?.refreshToken).to.eq(null);
      expect(got?.accessToken).to.eq('AT-plain-value');
    });

    it('a cipher text copied to the same provider of another identity reads as no token', async () => {
      const store = db.container.resolve(DbProviderTokenStore);
      await store.save(write);
      await store.save({ ...write, identity: BOB, subject: 'b', refreshToken: 'other' });
      await rawQuery(db.driver, `UPDATE authn_provider_token SET refresh_enc = (SELECT refresh_enc FROM authn_provider_token WHERE identity = 'user:${ALICE.id}') WHERE identity = 'user:${BOB.id}'`, [], QueryContext.Update);
      const got = await store.get(BOB, 'corp');
      expect(got?.refreshToken).to.eq(null);
      expect(got?.accessToken).to.eq('AT-plain-value');
    });

    // The state a row is in after its key was taken out of `previous`.
    const loseKey = () => rawQuery(db.driver, "UPDATE authn_provider_token SET key_id = 'gone-key-id-0001'", [], QueryContext.Update);
    // The state a row is in after its cipher text was changed.
    const tamper = () => rawQuery(db.driver, 'UPDATE authn_provider_token SET access_enc = refresh_enc, refresh_enc = access_enc', [], QueryContext.Update);

    it('a row whose key is no longer configured reads with both tokens null and keeps subject and scopes', async () => {
      const store = db.container.resolve(DbProviderTokenStore);
      await store.save(write);
      await loseKey();
      const got = await store.get(ALICE, 'corp');
      expect(got).to.include({ accessToken: null, refreshToken: null, subject: 'tid:oid', revokedAt: null });
      expect([...got!.scopes]).to.deep.eq(['files.read']);
    });

    for (const [failure, spoil, hidden] of [
      ['its key id is unknown', loseKey, /no configured key|add it to/],
      ['it fails authentication', tamper, /does not decrypt/],
    ] as const) {
      it(`a token that cannot be decrypted because ${failure} reads as null, and only a warning without the cipher's message says so`, async () => {
        const store = db.container.resolve(ObservedProviderTokenStore);
        await store.save(write);
        await spoil();

        const log = store.log;
        const warn = log.warn.bind(log);
        const lines: unknown[][] = [];
        log.warn = (...args: unknown[]) => void lines.push(args);
        let got: ProviderTokenRecord | null;
        try {
          got = await store.get(ALICE, 'corp');
        } finally {
          log.warn = warn;
        }

        expect(got).to.include({ accessToken: null, refreshToken: null });
        expect(lines).to.have.length(2);
        const logged = JSON.stringify(lines);
        expect(logged).to.contain('corp');
        expect(logged).not.to.match(hidden);
        expect(logged).not.to.match(/AT-plain-value|RT-plain-value|v1\./);
      });
    }

    it('save replaces a row that cannot be decrypted, and remove deletes one', async () => {
      const store = db.container.resolve(DbProviderTokenStore);
      await store.save(write);
      await loseKey();
      const saved = await store.save({ ...write, refreshToken: 'RT-new' });
      expect(saved.refreshToken).to.eq('RT-new');
      expect((await store.get(ALICE, 'corp'))?.accessToken).to.eq('AT-plain-value');
      await loseKey();
      expect(await store.remove(ALICE, 'corp')).to.eq(1);
      expect(await store.get(ALICE, 'corp')).to.eq(null);
    });

    it('refuses a provider name longer than the column', async () => {
      const err = await errorOf(() => db.container.resolve(DbProviderTokenStore).save({ ...write, provider: 'p'.repeat(65) }));
      expect(err).to.be.instanceOf(InvalidArgument);
    });

    it('refuses a provider name with "|", which would make the cipher context ambiguous', async () => {
      const store = db.container.resolve(DbProviderTokenStore);
      const calls = [
        () => store.save({ ...write, provider: 'a|b' }),
        () => store.saveIf({ ...write, provider: 'a|b' }, 1),
        () => store.get(ALICE, 'a|b'),
        () => store.remove(ALICE, 'a|b'),
        () => store.markRevoked(ALICE, 'a|b', 'x', 1),
        () => store.dropAccessToken(ALICE, 'a|b', 1),
      ];
      for (const run of calls) {
        const err = await errorOf(run);
        expect(err).to.be.instanceOf(InvalidArgument);
        expect((err as Error).message).to.contain('DbProviderTokenStore: provider must not contain "|"');
      }
      expect(await rawQuery(db.driver, 'SELECT * FROM authn_provider_token')).to.have.length(0);
    });

    it('refuses an empty token in its own name, never in the words of the cipher', async () => {
      const store = db.container.resolve(DbProviderTokenStore);
      for (const [field, over] of [['accessToken', { accessToken: '' }], ['refreshToken', { refreshToken: '' }]] as const) {
        for (const run of [() => store.save({ ...write, ...over }), () => store.saveIf({ ...write, ...over }, 1)]) {
          const err = await errorOf(run);
          expect(err).to.be.instanceOf(InvalidArgument);
          expect((err as Error).message).to.contain(`DbProviderTokenStore: ${field}`);
          expect((err as Error).message).not.to.match(/plain/);
        }
      }
    });

    it('refuses a scope that is empty or holds white space', async () => {
      const store = db.container.resolve(DbProviderTokenStore);
      for (const scopes of [[''], ['files.read mail.send']]) {
        expect(await errorOf(() => store.save({ ...write, scopes }))).to.be.instanceOf(InvalidArgument);
      }
    });
  });

  describe(`DbProviderTokenStore without a key (${kind})`, function () {
    this.timeout(60000);
    let db: TestDb;
    before(async function () {
      db = await bootDb(this, kind, 'ptok_nokey', { config: config(null) });
    });
    after(async () => db?.dispose());

    it('fails on first use with InvalidOption naming the config path', async () => {
      const err = await errorOf(() => db.container.resolve(DbProviderTokenStore).get(ALICE, 'corp'));
      expect(err).to.be.instanceOf(InvalidOption);
      expect((err as Error).message).to.contain('authn.providerTokens.encryptionKey.secret');
    });
  });
}
