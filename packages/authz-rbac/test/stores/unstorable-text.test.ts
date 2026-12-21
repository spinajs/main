import * as chai from 'chai';
import 'mocha';

import { AuthzAdminFailure, AuthzClock } from '@spinajs/authz';
import type { AuthzTx, PrincipalRef, ResourceRef } from '@spinajs/authz';
import type { OrmDriver } from '@spinajs/orm';

import { DbAssignmentStore, DbLinkStore, DbMembershipStore, DbRuleStore, subjectKeyOf } from '../../src/index.js';
import type { RuleDef } from '../../src/index.js';
import { bootDb } from '../support/db.js';
import type { Dialect, TestDb } from '../support/db.js';

const expect = chai.expect;

const NUL = 'a\u0000b';
const AT = new Date('2026-10-01T12:00:00.000Z');
const P1: ResourceRef = { type: 'project', id: 'p1' };
const NUL_SCOPE: ResourceRef = { type: 'project', id: NUL };
const alice: PrincipalRef = { type: 'user', id: 'alice' };
const root: PrincipalRef = { type: 'user', id: 'root' };
const NOTHING = { items: [], total: 0 };
const RULE: Omit<RuleDef, 'source'> = { id: 'r1', kind: 'restrict', scope: P1, allow: [alice] };

class FixedClock extends AuthzClock {
  now(): Date {
    return AT;
  }
}

for (const kind of ['sqlite', 'pglite'] as const satisfies readonly Dialect[]) {
  describe(`The DB stores asked for a text no column can hold (${kind})`, function () {
    this.timeout(60000);

    let db: TestDb<'sqlite' | 'pglite'>;
    let assignments: DbAssignmentStore;
    let rules: DbRuleStore;
    let links: DbLinkStore;

    const inTx = <R>(fn: (tx: AuthzTx) => Promise<R>): Promise<R> => db.driver.transaction((driver: OrmDriver) => fn({ driver }));

    const notFound = async (work: (tx: AuthzTx) => Promise<unknown>): Promise<void> => {
      const err = await inTx(work).then(
        () => undefined,
        (e: unknown) => e,
      );
      expect(err).to.be.instanceOf(AuthzAdminFailure);
      expect((err as AuthzAdminFailure).code).to.equal('not_found');
    };

    before(async function () {
      db = await bootDb(this, kind, 'unstorable_text');
      db.container.register(FixedClock).as(AuthzClock);
      assignments = db.container.resolve(DbAssignmentStore);
      rules = db.container.resolve(DbRuleStore);
      links = db.container.resolve(DbLinkStore);
      const created_at = AT;
      await db.driver.insert().into('authz_assignment').values({ id: 'a1', subject_type: 'user', subject_id: 'alice', subject_role: '', subject_key: subjectKeyOf(alice), role: 'editor', scope_type: 'project', scope_id: 'p1', tags: '', expires_at: null, granted_by: null, source: 'db', created_at });
      await db.driver.insert().into('authz_link').values({ id: 'l1', token_hash: 'v1:x', scope_type: 'project', scope_id: 'p1', attributes: '{}', expires_at: null, revoked_at: null, created_by: null, created_at });
      await db.driver.insert().into('authz_subject_membership').values({ member_key: 'user:alice', set_key: 'group:g1#member', depth: 1, expires_at: null });
      await inTx((tx) => rules.put(RULE, root, tx));
    });

    after(async () => {
      await db?.dispose();
    });

    it('assignments: no row by scope, subject or role, and none is revoked', async () => {
      for (const filter of [{ scope: NUL_SCOPE }, { subject: { type: 'user', id: NUL } }, { role: NUL }, { scope: P1, role: NUL }]) {
        expect(await assignments.list(filter, AT)).to.deep.equal(NOTHING);
        expect(await assignments.find({ ...filter, at: AT })).to.deep.equal(NOTHING);
      }
      expect(await assignments.holders('editor', NUL_SCOPE, AT)).to.deep.equal([]);
      expect(await inTx((tx) => assignments.revokeWhere({ scope: P1, role: NUL }, tx))).to.deep.equal([]);
      expect(await inTx((tx) => assignments.forgetScope(NUL_SCOPE, tx))).to.deep.equal([]);
      expect((await assignments.list({}, AT)).total).to.equal(1);
    });

    it('assignments: an unknown id', async () => {
      expect(await assignments.byId(NUL)).to.equal(null);
      await notFound((tx) => assignments.revoke(NUL, root, tx));
      await notFound((tx) => assignments.setTags(NUL, ['x'], tx));
    });

    it('assignments and memberships: the other keys of a principal still count', async () => {
      expect((await assignments.forSubjects([{ type: 'user', id: NUL }, alice], AT)).map((a) => a.id)).to.deep.equal(['a1']);
      const memberships = db.container.resolve(DbMembershipStore);
      expect(await memberships.setsOf([`user:${NUL}`, 'user:alice'], AT)).to.deep.equal([{ setKey: 'group:g1#member' }]);
    });

    it('rules: no row by scope, and an unknown id', async () => {
      expect(await rules.list({ scope: NUL_SCOPE })).to.deep.equal(NOTHING);
      expect(await rules.find({ scope: NUL_SCOPE })).to.deep.equal(NOTHING);
      expect(await rules.byId(NUL)).to.equal(null);
      await notFound((tx) => rules.delete(NUL, tx));
      expect(await inTx((tx) => rules.forgetScope(NUL_SCOPE, tx))).to.deep.equal([]);
      expect((await rules.list()).total).to.equal(1);
    });

    it('rules: the rules of the other nodes of a path still apply', async () => {
      expect((await rules.forPath([NUL_SCOPE, P1], AT)).map((r) => r.id)).to.deep.equal(['r1']);
    });

    it('links: no row by scope, and an unknown id', async () => {
      expect(await links.find({ scope: NUL_SCOPE })).to.deep.equal(NOTHING);
      expect(await links.byId(NUL)).to.equal(null);
      await notFound((tx) => links.revoke(NUL, root, tx));
      expect(await inTx((tx) => links.forgetScope(NUL_SCOPE, tx))).to.deep.equal([]);
      expect((await links.find({})).total).to.equal(1);
    });
  });
}
