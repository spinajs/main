import 'mocha';
import { expect } from 'chai';
import { AssignmentRecord, DbAssignmentStore, DbRuleStore, RuleRecord } from '@spinajs/authz-rbac';
import type { AssignmentSubject } from '@spinajs/authz-rbac';
import type { ModelBaseClass } from '@spinajs/orm';
import { migrateTestDatabase } from '@spinajs/orm/testing';
import { historyOf } from '@spinajs/orm-history';
import { useTestApp } from '@spinajs/testing';

import '../../src/rbac/index.js';
import { configOf, inTx, user } from '../support/rbac.js';

const P1 = { type: 'project', id: 'p1' };
const P2 = { type: 'project', id: 'p2' };
const G1 = { type: 'group', id: 'g1' };
const G1_MEMBERS: AssignmentSubject = { set: { role: 'member', scope: G1 } };
const root = user('root');

/** The row events of `id` as `[op, changed columns]`, oldest first. */
async function eventsOf(model: ModelBaseClass, id: string): Promise<Array<[string, string[]]>> {
  return (await historyOf(model).of(id)).map((e): [string, string[]] => [e.op, [...e.changed]]);
}

describe('every write of the rbac stores is a row event on the authz-state trail', function () {
  this.timeout(60_000);
  const app = useTestApp(() => ({ config: configOf('sqlite') }));
  let assignments: DbAssignmentStore;
  let rules: DbRuleStore;

  beforeEach(async () => {
    await migrateTestDatabase(app().container);
    assignments = await app().resolve(DbAssignmentStore);
    rules = await app().resolve(DbRuleStore);
  });

  it('records each single-row write of DbAssignmentStore, under db.WriteCapture.Required', async () => {
    const a = await inTx((tx) => assignments.assign({ subject: user('u1'), role: 'editor', scope: P1, tags: [] }, root, tx));
    await inTx((tx) => assignments.assign({ subject: user('u1'), role: 'editor', scope: P1, tags: ['x'] }, root, tx));
    await inTx((tx) => assignments.setTags(a.id, ['y'], tx));
    await inTx((tx) => assignments.update(a.id, { tags: ['z'], expiresAt: new Date(Date.now() + 60_000) }, root, tx));
    await inTx((tx) => assignments.setExpiry(a.id, null, tx));
    await inTx((tx) => assignments.addTags(a.id, ['w'], tx));
    await inTx((tx) => assignments.removeTags(a.id, ['w'], tx));
    await inTx((tx) => assignments.revoke(a.id, root, tx));
    expect(await eventsOf(AssignmentRecord, a.id)).to.deep.equal([
      ['insert', []],
      ['update', ['tags']],
      ['update', ['tags']],
      ['update', ['expires_at', 'tags']],
      ['update', ['expires_at']],
      ['update', ['tags']],
      ['update', ['tags']],
      ['delete', []],
    ]);
  });

  it('records one delete for every row the multi-row deletes of DbAssignmentStore remove', async () => {
    const grant = (subject: AssignmentSubject, role: string, scope: { type: string; id: string }) => inTx((tx) => assignments.assign({ subject, role, scope, tags: [] }, root, tx));
    const b = await grant(user('u2'), 'editor', P1);
    const c = await grant(user('u3'), 'editor', P2);
    const d = await grant(user('u4'), 'member', G1);
    const e = await grant(G1_MEMBERS, 'editor', P2);
    expect((await inTx((tx) => assignments.revokeWhere({ scope: P1, role: 'editor' }, tx))).map((x) => x.id)).to.deep.equal([b.id]);
    expect((await inTx((tx) => assignments.revokeSubjects([user('u3')], tx))).map((x) => x.id)).to.deep.equal([c.id]);
    expect((await inTx((tx) => assignments.forgetScope(G1, tx))).map((x) => x.id)).to.have.members([d.id, e.id]);
    for (const id of [b.id, c.id, d.id, e.id]) expect(await eventsOf(AssignmentRecord, id), id).to.deep.equal([['insert', []], ['delete', []]]);
  });

  it('records the rule row of each write of DbRuleStore, and nothing for its subject rows', async () => {
    await inTx((tx) => rules.put({ id: 'r1', kind: 'restrict', scope: P1, allow: [user('u1')] }, root, tx));
    await inTx((tx) => rules.put({ id: 'r1', kind: 'restrict', scope: P1, allow: [user('u2')] }, root, tx));
    // The same rule again: an update that changes no column records nothing.
    await inTx((tx) => rules.put({ id: 'r1', kind: 'restrict', scope: P1, allow: [user('u2')] }, root, tx));
    // Equal by value, another key order: no event either, although the stored text of `definition` changed.
    await inTx((tx) => rules.put({ id: 'r1', kind: 'restrict', scope: P1, allow: [{ id: 'u2', type: 'user' }] }, root, tx));
    await inTx((tx) => rules.remove('r1', tx));
    await inTx((tx) => rules.put({ id: 'r2', kind: 'cap', scope: G1, maxRole: null }, root, tx));
    await inTx((tx) => rules.put({ id: 'r3', kind: 'restrict', scope: P2, allow: [G1_MEMBERS] }, root, tx));
    const forgotten = await inTx((tx) => rules.forgetScopeEntries(G1, tx));
    expect([forgotten.rules.map((r) => r.id), forgotten.subjects.map((s) => s.ruleId)]).to.deep.equal([['r2'], ['r3']]);
    expect(await eventsOf(RuleRecord, 'r1')).to.deep.equal([['insert', []], ['update', ['definition']], ['delete', []]]);
    expect(await eventsOf(RuleRecord, 'r2')).to.deep.equal([['insert', []], ['delete', []]]);
    // Narrowed by the forget: only authz_rule_subject changed, which no replay verdict reads.
    expect(await eventsOf(RuleRecord, 'r3')).to.deep.equal([['insert', []]]);
  });
});
