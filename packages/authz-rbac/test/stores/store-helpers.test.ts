import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import 'mocha';

import { AuthzAdminFailure, AuthzConfigError, AuthzDomains, GLOBAL, principalKey } from '@spinajs/authz';
import type { AuthzTx } from '@spinajs/authz';
import { testHost } from '@spinajs/authz-testing';
import { Container, DI, Singleton } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { OrmDriver, QueryContext, TransactionRequired } from '@spinajs/orm';

import * as rbac from '../../src/index.js';
import { bumpVersion, normaliseTags, parsePrincipalKey, parseTags, readVersion, requireTransaction, scopeFromColumns, scopeToColumns, storeDomain, subjectFromColumns, subjectToColumns, VersionRecord } from '../../src/index.js';
import { bootDb, DB_KINDS, rawQuery, TestDb } from '../support/db.js';
import { statementsOf } from '../support/statements.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

describe('store helpers', () => {
  describe('tags (D-L2-6)', () => {
    it('normalise to sorted, deduplicated ,a,b, text; none is the empty text', () => {
      expect(normaliseTags(['b', 'a', 'a'])).to.eq(',a,b,');
      expect(normaliseTags(['x'])).to.eq(',x,');
      expect(normaliseTags([])).to.eq('');
      expect(normaliseTags(undefined)).to.eq('');
      expect(normaliseTags(['50%', 'a_b'])).to.eq(',50%,a_b,');
    });

    it('refuse an empty tag, a tag with the separator or a non-string, naming it', () => {
      for (const [tags, named] of [
        [[''], '""'],
        [['a,b'], '"a,b"'],
        [[1 as unknown as string], '1'],
      ] as const) {
        expect(() => normaliseTags(tags), named).to.throw(AuthzAdminFailure, named);
      }
      try {
        normaliseTags(['a,b']);
      } catch (e) {
        expect((e as AuthzAdminFailure).code).to.eq('invalid_tags');
        expect((e as AuthzAdminFailure).field).to.eq('tags');
      }
    });

    it('parse back to the sorted list; the empty text is no tags', () => {
      expect(parseTags(',a,b,')).to.deep.eq(['a', 'b']);
      expect(parseTags('')).to.deep.eq([]);
      expect(parseTags(null)).to.deep.eq([]);
    });
  });

  describe('subject and scope columns (D-L2-7)', () => {
    it('map a principal to (type, id, "") and back', () => {
      expect(subjectToColumns({ type: 'user', id: 'u1' })).to.deep.eq({ subject_type: 'user', subject_id: 'u1', subject_role: '' });
      expect(subjectFromColumns('user', 'u1', '')).to.deep.eq({ type: 'user', id: 'u1' });
    });

    it('map a subject set to (scope type, scope id, role) and back', () => {
      const set = { set: { role: 'group.member', scope: { type: 'group', id: 'g1' } } };
      expect(subjectToColumns(set)).to.deep.eq({ subject_type: 'group', subject_id: 'g1', subject_role: 'group.member' });
      expect(subjectFromColumns('group', 'g1', 'group.member')).to.deep.eq(set);
    });

    it('refuse a subject set with an empty role', () => {
      expect(() => subjectToColumns({ set: { role: '', scope: { type: 'group', id: 'g1' } } })).to.throw(AuthzConfigError);
    });

    it('map GLOBAL to ($global, "") and a type-level ref to (type, "")', () => {
      expect(scopeToColumns(GLOBAL)).to.deep.eq({ scope_type: '$global', scope_id: '' });
      expect(scopeFromColumns('$global', '')).to.eq(GLOBAL);
      expect(scopeToColumns({ type: 'project', id: 'p1' })).to.deep.eq({ scope_type: 'project', scope_id: 'p1' });
      expect(scopeFromColumns('project', 'p1')).to.deep.eq({ type: 'project', id: 'p1' });
      expect(scopeToColumns({ type: 'project' })).to.deep.eq({ scope_type: 'project', scope_id: '' });
      expect(scopeFromColumns('project', '')).to.deep.eq({ type: 'project' });
    });

    it('parse principalKey() back, a type with ":" or "%" included', () => {
      for (const p of [
        { type: 'user', id: 'u1' },
        { type: 'user', id: 'a:b' },
        { type: 'odd:type%', id: 'x' },
      ]) {
        expect(parsePrincipalKey(principalKey(p))).to.deep.eq(p);
      }
      expect(parsePrincipalKey('no-separator')).to.eq(undefined);
      expect(parsePrincipalKey(null)).to.eq(undefined);
    });
  });

  describe('storeDomain (D-L2-3)', () => {
    let domain: IContainer | undefined;

    // AuthzDomains.create reads the root Configuration.
    before(async () => {
      await testHost.installHost();
    });

    after(async () => {
      await domain?.dispose();
      await testHost.uninstallHost();
    });

    it('is root outside an authz domain and the domain name inside one', () => {
      expect(storeDomain(DI.child())).to.eq('root');

      domain = DI.resolve(AuthzDomains).create('l2_t3_domain');
      expect(storeDomain(domain)).to.eq('l2_t3_domain');
      expect(storeDomain(domain.child())).to.eq('l2_t3_domain');
    });

    it('refuses a container the AuthzDomains singleton cannot place instead of guessing root', async () => {
      @Singleton()
      class NoDomains extends AuthzDomains {
        create(): IContainer {
          throw new Error('unused');
        }
        container(): IContainer {
          throw new Error('unused');
        }
        async service(): Promise<never> {
          throw new Error('unused');
        }
        resolved(): undefined {
          throw new Error('unused');
        }
        names(): readonly string[] {
          return [];
        }
        describe(): undefined {
          return undefined;
        }
        lineage(): readonly string[] {
          return [];
        }
      }
      const c = new Container();
      c.register(NoDomains).as(AuthzDomains);
      await c.resolve(AuthzDomains);
      expect(() => storeDomain(c.child())).to.throw(AuthzConfigError, /not inside any authz domain/);
    });
  });

  describe('connection plumbing', () => {
    it('is gone: the records and requireTransaction replace it', () => {
      for (const name of ['transactionDriver', 'storeTransactionDriver', 'storeConnection', 'authzConnection', 'RBAC_CONNECTION_KEY', 'ADMIN_CONNECTION_KEY', 'toDate', 'isUniqueViolation']) expect(rbac, name).to.not.have.property(name);
      expect(rbac).to.have.property('requireTransaction');
    });

    it('requireTransaction refuses a tx without an OrmDriver', () => {
      expect(() => requireTransaction(VersionRecord, { driver: {} }, 'test')).to.throw(AuthzConfigError, /OrmDriver/);
      expect(() => requireTransaction(VersionRecord, { driver: undefined }, 'test')).to.throw(AuthzConfigError, /OrmDriver/);
    });
  });
});

for (const kind of DB_KINDS) {
  describe(`authz_version helpers (${kind})`, function () {
    this.timeout(60000);

    let db: TestDb;

    const inTx = <R>(fn: (tx: AuthzTx) => Promise<R>): Promise<R> => db.driver.transaction((driver: OrmDriver) => fn({ driver }));

    before(async function () {
      db = await bootDb(this, kind, 'version_helpers', { second: true });
    });

    after(async () => {
      await db?.dispose();
    });

    it('read 0 for an absent domain, create the row at 1, bump by one, keep domains apart', async () => {
      expect(await readVersion('root')).to.eq('0');

      await inTx((tx) => bumpVersion(tx, 'root'));
      expect(await readVersion('root')).to.eq('1');

      await inTx(async (tx) => {
        await bumpVersion(tx, 'root');
        await bumpVersion(tx, 'tenant');
      });

      expect(await readVersion('root')).to.eq('2');
      expect(await readVersion('tenant')).to.eq('1');

      const rows = (await rawQuery(db.driver, 'SELECT domain, version FROM authz_version ORDER BY domain', [], QueryContext.Select)) as { domain: string; version: unknown }[];
      expect(rows.map((r) => [r.domain, String(r.version)])).to.deep.eq([
        ['root', '2'],
        ['tenant', '1'],
      ]);
    });

    it('bumps an existing row with one UPDATE', async () => {
      await inTx((tx) => bumpVersion(tx, 'once'));

      const { statements } = await statementsOf(db.driver, () => inTx((tx) => bumpVersion(tx, 'once')));

      const writes = statements.filter((s) => s.context === QueryContext.Insert || s.context === QueryContext.Update);
      expect(writes).to.have.length(1);
      expect(writes[0].sql).to.match(/^UPDATE .*authz_version.* \+ /i);
      expect(await readVersion('once')).to.eq('2');
    });

    it('bumpVersion refuses to run outside a transaction', async () => {
      await expect(bumpVersion({ driver: db.driver }, 'root')).to.be.rejectedWith(AuthzConfigError, /transaction/);
    });

    it('requireTransaction gives the driver of a transaction on the record connection and refuses anything else', async () => {
      await inTx(async (tx) => {
        expect(requireTransaction(VersionRecord, tx, 'test')).to.equal(db.driver);
      });
      expect(() => requireTransaction(VersionRecord, { driver: {} }, 'test')).to.throw(AuthzConfigError, 'test: AuthzTx.driver must be the OrmDriver of an AuthzAdmin transaction');
      expect(() => requireTransaction(VersionRecord, { driver: db.driver }, 'test')).to.throw(AuthzConfigError, 'test: stores write only inside an AuthzAdmin transaction, and none is in scope');
      try {
        requireTransaction(VersionRecord, { driver: db.driver }, 'test');
      } catch (e) {
        expect((e as Error).cause).to.be.instanceOf(TransactionRequired);
      }
      await db.second!.transaction(async (driver: OrmDriver) => {
        expect(() => requireTransaction(VersionRecord, { driver }, 'test')).to.throw(AuthzConfigError, `test: the AuthzTx runs on connection "l2-version_helpers-second", but authz_version is on connection ${JSON.stringify(db.driver.Options.Name)} (db.Aliases.authz)`);
      });
    });
  });
}
