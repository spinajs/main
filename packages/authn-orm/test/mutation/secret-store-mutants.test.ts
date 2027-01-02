import { FakeIdentityStore, MemoryPasswordCredentialStore, bites, fakeSeedPort } from '@spinajs/authn-testing';
import type { HarnessFactory } from '@spinajs/authn-testing';
import type { IdentityRef } from '@spinajs/authn/contracts';
import { sha256 } from '@spinajs/util/crypto';
import 'mocha';

import { AuthnSecret, DbSecretStore, identityKey, parseIdentityKey } from '../../src/index.js';
import { bootDb } from '../support/db.js';
import type { TestDb } from '../support/db.js';

const rowsOf = (identity: IdentityRef) => AuthnSecret.query().where('identity', identityKey(identity));

/** Mutant: a new secret leaves the older one of its identity and purpose live. */
class KeepsOlder extends DbSecretStore {
  async issue(identity: IdentityRef, purpose: string, ttlSeconds: number, value?: string): Promise<string> {
    const older = await rowsOf(identity).where('purpose', purpose);
    const raw = await super.issue(identity, purpose, ttlSeconds, value);
    for (const { id, secret_hash, expires_at, created_at } of older) {
      await AuthnSecret.insert({ id, identity: identityKey(identity), purpose, secret_hash, expires_at, created_at });
    }
    return raw;
  }
}

/** Mutant: a redeemed secret can be redeemed again. */
class Reusable extends DbSecretStore {
  async redeem(identity: IdentityRef, purpose: string, raw: string): Promise<boolean> {
    const redeemed = await super.redeem(identity, purpose, raw);
    if (redeemed) await super.issue(identity, purpose, 60, raw);
    return redeemed;
  }
}

/** Mutant: a secret redeems for every purpose of its identity. */
class IgnoresPurpose extends DbSecretStore {
  async redeem(identity: IdentityRef, _purpose: string, raw: string): Promise<boolean> {
    for (const { purpose } of await rowsOf(identity)) {
      if (await super.redeem(identity, purpose, raw)) return true;
    }
    return false;
  }
}

/** Mutant: a secret lives longer than it was issued for. */
class Outlives extends DbSecretStore {
  async issue(identity: IdentityRef, purpose: string, ttlSeconds: number, value?: string): Promise<string> {
    return super.issue(identity, purpose, ttlSeconds + 3600, value);
  }
}

/** Mutant: the row holds the secret itself. */
class StoresRaw extends DbSecretStore {
  async issue(identity: IdentityRef, purpose: string, ttlSeconds: number, value?: string): Promise<string> {
    const raw = await super.issue(identity, purpose, ttlSeconds, value);
    await AuthnSecret.update({ secret_hash: raw }).where('identity', identityKey(identity)).where('purpose', purpose);
    return raw;
  }
}

/** Mutant: a chosen value is hashed without its identity and purpose, so only its latest owner holds it. */
class OneOwnerPerValue extends DbSecretStore {
  async issue(identity: IdentityRef, purpose: string, ttlSeconds: number, value?: string): Promise<string> {
    const raw = await super.issue(identity, purpose, ttlSeconds, value);
    const secret_hash = sha256(raw);
    await AuthnSecret.destroy().where('secret_hash', secret_hash);
    await AuthnSecret.update({ secret_hash }).where('identity', identityKey(identity)).where('purpose', purpose);
    return raw;
  }
}

const withStore =
  (Store: new () => DbSecretStore): HarnessFactory =>
  () => ({
    secrets: new Store(),
    secretStorage: {
      rows: async () => (await AuthnSecret.query()).map((r) => ({ identity: parseIdentityKey(r.identity), purpose: r.purpose, hash: r.secret_hash, expiresAt: r.expires_at.toJSDate(), usedAt: r.used_at?.toJSDate() ?? null })),
    },
    seed: fakeSeedPort(new FakeIdentityStore(), new MemoryPasswordCredentialStore()),
  });

describe('secret store mutation checks', function () {
  this.timeout(60_000);

  let db: TestDb;

  before(async function () {
    db = await bootDb(this, 'sqlite', 'secret_mutants');
  });

  after(() => db?.dispose());

  const fails = (fault: string, Mutant: new () => DbSecretStore, title: string) => it(`${fault} fails: ${title}`, () => bites(title, withStore(DbSecretStore), withStore(Mutant)));

  fails('an older secret that stays live', KeepsOlder, 'A11 only the latest secret per purpose is live');
  fails('a secret that can be used again', Reusable, 'A11 a secret redeems once');
  fails('a secret that redeems for any purpose', IgnoresPurpose, 'A11 a secret is bound to its purpose');
  fails('a secret that lives too long', Outlives, 'A11 a secret expires');
  fails('a row that holds the secret', StoresRaw, 'A11 only the SHA-256 of a secret is stored');
  fails('a chosen value that has one owner', OneOwnerPerValue, 'A11 one chosen value is live for several identities and purposes at once');
});
