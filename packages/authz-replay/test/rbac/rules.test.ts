import 'mocha';
import { expect } from 'chai';
import { replayDecision } from '@spinajs/authz-ir';
import { AUTHZ_RULE_TABLE, AssignmentRecord, DbAssignmentStore, DbRuleStore, LinkRecord, MembershipRecord, RuleRecord, RuleSubjectRecord, VersionRecord } from '@spinajs/authz-rbac';
import { modelDriver } from '@spinajs/orm';
import { migrateTestDatabase } from '@spinajs/orm/testing';
import { HistoryConfigError, historyOf } from '@spinajs/orm-history';
import { useTestApp } from '@spinajs/testing';

import { RuleRowSplicer } from '../../src/rbac/index.js';
import { DIALECTS, REQUIRED, WINDOW, configOf, cover, frozen, inTx, recordOf, rulesIR, trailDeps, user } from '../support/rbac.js';

for (const dialect of DIALECTS) {
  describe(`RuleRowSplicer over row history (${dialect})`, function () {
    this.timeout(120_000);
    const app = useTestApp(() => ({ config: configOf(dialect) }));
    const ir = rulesIR();
    const deps = () => trailDeps(ir, [new RuleRowSplicer()]);
    let assignments: DbAssignmentStore;
    let rules: DbRuleStore;
    const grant = (u: string, id: string) => inTx((tx) => assignments.assign({ subject: user(u), role: 'editor', scope: { type: 'project', id } }, user('root'), tx));

    beforeEach(async () => {
      await migrateTestDatabase(app().container);
      await cover();
      assignments = await app().resolve(DbAssignmentStore);
      rules = await app().resolve(DbRuleStore);
    });

    it('replays an allow faithfully with no rule at T, a threshold rule of another permission, and a rule added after T', () =>
      frozen(async (clock) => {
        // Only the two tables a verdict reads are on the trail; the others cannot be (no one-column key) and need not be.
        expect(() => historyOf(AssignmentRecord)).to.not.throw();
        expect(() => historyOf(RuleRecord)).to.not.throw();
        for (const model of [RuleSubjectRecord, MembershipRecord, LinkRecord, VersionRecord]) expect(() => historyOf(model), model.name).to.throw(HistoryConfigError);

        await grant('ann', 'a1');
        await inTx((tx) => rules.put({ id: 'view-only', kind: 'threshold', scope: { type: 'project', id: 'a1' }, permissions: ['project:view'], minRole: 'editor' }, user('root'), tx));
        clock.tick(4 * WINDOW);
        const record = await recordOf(ir, 'ann', 'project:edit', 'a1', true);
        clock.tick(4 * WINDOW);
        await inTx((tx) => rules.put({ id: 'late', kind: 'restrict', scope: { type: 'project', id: 'a1' }, allow: [] }, user('root'), tx));
        await inTx((tx) => rules.remove('view-only', tx));
        const report = await replayDecision(record, deps());
        expect(report).to.deep.include({ replay: 'faithful', evidence: 'outcome', outcome: { recorded: 'allow', replayed: 'allow' } });
        expect(report.reads.filter((r) => r.kind === 'rule').map((r) => [r.key, r.origin])).to.have.deep.members([
          ['late', 'history'],
          ['view-only', 'history'],
        ]);
      }));

    it('leaves an applicable rule opaque, and names a rule whose row changed outside the stream', () =>
      frozen(async (clock) => {
        await grant('bo', 'b1');
        await inTx((tx) => rules.put({ id: 'narrow', kind: 'restrict', scope: { type: 'project', id: 'b1' }, allow: [user('bo')] }, user('root'), tx));
        clock.tick(4 * WINDOW);
        const record = await recordOf(ir, 'bo', 'project:edit', 'b1', true);
        clock.tick(4 * WINDOW);
        const opaque = await replayDecision(record, deps());
        expect(opaque.replay).to.equal('unreplayable');
        expect(opaque.missing).to.deep.include({ input: 'opaque', key: 'rbac rule narrow', reason: 'the IR cannot see it' });

        // A builder without a model is no statement the capture sees, and is refused while the table is on the list.
        app().config.set('db.WriteCapture.Required', []);
        try {
          await modelDriver(RuleRecord).update().in(AUTHZ_RULE_TABLE).update({ kind: 'cap' }).where('id', 'narrow');
        } finally {
          app().config.set('db.WriteCapture.Required', REQUIRED);
        }
        const gap = await replayDecision(record, deps());
        expect(gap.replay).to.equal('unreplayable');
        expect(gap.missing.map((m) => [m.input, m.key])).to.deep.include(['rule', 'narrow']);
      }));

    // sameImage compares JSON object text by value, so the reordered text is the same image as the rule's last event.
    it('reads a rule put again with equal values in another key order as a known state, never as a gap', () =>
      frozen(async (clock) => {
        await grant('cy', 'c1');
        await inTx((tx) => rules.put({ id: 'reordered', kind: 'restrict', scope: { type: 'project', id: 'c1' }, allow: [{ type: 'user', id: 'cy' }] }, user('root'), tx));
        clock.tick(4 * WINDOW);
        const record = await recordOf(ir, 'cy', 'project:edit', 'c1', true);
        clock.tick(4 * WINDOW);
        // Equal by value, so history records nothing, while the store wrote the new text of `definition`.
        await inTx((tx) => rules.put({ id: 'reordered', kind: 'restrict', scope: { type: 'project', id: 'c1' }, allow: [{ id: 'cy', type: 'user' }] }, user('root'), tx));
        // A store that sorted the keys would make this case prove nothing.
        const stored = (await historyOf(RuleRecord).currentWhere({ id: 'reordered' }, 1)).get('reordered')?.definition;
        expect(typeof stored === 'string' ? stored : JSON.stringify(stored)).to.include('{"id":"cy","type":"user"}');
        const report = await replayDecision(record, deps());
        expect(report.replay).to.equal('unreplayable');
        expect(report.missing).to.deep.include({ input: 'opaque', key: 'rbac rule reordered', reason: 'the IR cannot see it' });
        expect(report.missing.map((m) => [m.input, m.key])).to.not.deep.include(['rule', 'reordered']);
        expect(report.reads.filter((r) => r.kind === 'rule' && r.key === 'reordered').map((r) => r.origin)).to.not.include('gap');
      }));
  });
}
