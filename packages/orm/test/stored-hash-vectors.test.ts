import 'mocha';
import { expect } from 'chai';
import { encodeCursor, keysetHash } from '../src/keyset.js';
import { advisoryKeyPair, migrationLockAdvisoryMark } from '../src/migration-lock.js';
import { migrationChecksum } from '../src/migration-service.js';
import { fingerprint } from '../src/explain/fingerprint.js';
import { OrmMigration } from '../src/interfaces.js';

// Expected values are literals computed once with node:crypto: stored checksums, cursors and lock keys must not change.
describe('stored hash vectors', () => {
  it('migrationChecksum is sha256 hex of the class source text', () => {
    class Fixed extends OrmMigration {
      public static toString(): string {
        return 'fixed source ü';
      }
      public async up() {}
      public async down() {}
    }
    expect(migrationChecksum(Fixed)).to.equal('2683bd25c0ed20e7574c80b65acb0ab042fc286703c21456d139ca59e9aa6965');
  });

  it('keysetHash is the first 16 base64url chars of sha256 of the column/order pairs', () => {
    expect(
      keysetHash([
        { column: 'Id', order: 'asc' },
        { column: 'CreatedAt', order: 'desc' },
      ]),
    ).to.equal('BEOztv2V30W3e3Xn');
  });

  it('encodeCursor is unpadded base64url of the UTF-8 JSON payload', () => {
    expect(encodeCursor([{ column: 'Id', order: 'asc' }], { Id: 'ünï' })).to.equal('eyJoIjoiQXVJZFBJUW9ObXRZTkwybCIsInYiOlsiw7xuw68iXX0');
  });

  it('migration lock mark and advisory key pair derive from sha256 of the key', () => {
    expect(migrationLockAdvisoryMark('spinajs_migration:db::tbl')).to.equal(':advisory:b089dc8e');
    expect(advisoryKeyPair('spinajs_migration:db::tbl')).to.eql([-1333142386, 821847408]);
  });

  it('fingerprint is the first 16 hex chars of sha256 of the normalized statement', () => {
    expect(fingerprint('SELECT   * FROM t WHERE a IN (?) AND ünï = ?')).to.equal('5acc46e86764c194');
  });
});
