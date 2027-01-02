import 'mocha';
import assert from 'node:assert/strict';

import { DbWebAuthnCredentialStore } from '../src/db.js';
import { bootDb } from './support/db.js';
import type { TestDb } from './support/db.js';
import { ALICE } from './support/fixtures.js';

describe('credential row key', function () {
  this.timeout(30000);

  let db: TestDb;
  before(async () => {
    db = await bootDb();
  });
  after(async () => {
    await db.dispose();
  });

  // id_hash is the primary key of stored rows: a changed digest would orphan every credential.
  it('keys a stored credential by the SHA-256 hex of its id', async () => {
    await (await db.container.resolve(DbWebAuthnCredentialStore)).add({
      credentialId: 'Y3JlZC0x',
      identity: ALICE,
      publicKey: new Uint8Array([1, 2, 3]),
      counter: 0,
      createdAt: new Date('2026-10-21T10:00:00.000Z'),
    });
    const rows = await db.driver.select().from('authn_webauthn_credential').select('id_hash').asRaw<{ id_hash: string }[]>();
    assert.deepEqual(
      rows.map((r) => r.id_hash),
      ['90bcb48174d87f5acc7872c553a9c69a3105da3be496d13b181ff415a3883a69'],
    );
  });
});
