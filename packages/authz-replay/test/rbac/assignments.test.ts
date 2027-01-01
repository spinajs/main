import 'mocha';
import { expect } from 'chai';
import { randomUUID } from 'node:crypto';
import { DecisionReplay, GLOBAL } from '@spinajs/authz';
import type { ChangeKind } from '@spinajs/authz';
import { GLOBAL_OBJECT, GLOBAL_TYPE, HistoricalTupleSource, StoreUnreadable, canonicalize, policyHash, replayDecision } from '@spinajs/authz-ir';
import type { ObjectRef, TupleSubjectRef } from '@spinajs/authz-ir';
import { DbDecisionLog } from '@spinajs/authz-orm/audit';
import { recordPolicyVersion } from '@spinajs/authz-orm/changelog';
import { AUTHZ_ASSIGNMENT_TABLE, AssignmentRecord, DbAssignmentStore } from '@spinajs/authz-rbac';
import type { AssignmentSubject } from '@spinajs/authz-rbac';
import { DI } from '@spinajs/di';
import { modelDriver } from '@spinajs/orm';
import { migrateTestDatabase } from '@spinajs/orm/testing';
import { historyOf } from '@spinajs/orm-history';
import { useTestApp } from '@spinajs/testing';

import { TrailChangeReaders, rowKeyState, trailReplay } from '../../src/index.js';
import type { KindLayout } from '../../src/index.js';
import { AssignmentRowContributor } from '../../src/rbac/index.js';
import { DIALECTS, WINDOW, configOf, cover, frozen, inTx, recordOf, rolesIR, trailDeps, user } from '../support/rbac.js';

const G1_MEMBERS: AssignmentSubject = { set: { role: 'member', scope: { type: 'group', id: 'g1' } } };
const EDIT = { edit: { computed: 'role__editor' }, publish: { caveat: 'published', of: { computed: 'role__editor' } } };
const PUBLISHED = { published: { params: {}, expr: { attr: 'scope.project.status', eq: 'published' } } };

const label = (s: TupleSubjectRef | ObjectRef): string => `${s.type}:${s.id}${'relation' in s && s.relation !== undefined ? `#${s.relation}` : ''}`;

async function collect(it: AsyncIterable<TupleSubjectRef | ObjectRef>): Promise<string[]> {
  const out: string[] = [];
  for await (const s of it) out.push(label(s));
  return out.sort();
}

for (const dialect of DIALECTS) {
  describe(`RBAC assignments replayed from row history (${dialect})`, function () {
    this.timeout(120_000);
    const app = useTestApp(() => ({ config: configOf(dialect) }));
    let store: DbAssignmentStore;
    const assign = (subject: AssignmentSubject, role: string, scope: { type: string; id?: string }, expiresAt?: Date, tags: string[] = []) =>
      inTx((tx) => store.assign({ subject, role, scope, tags, ...(expiresAt === undefined ? {} : { expiresAt }) }, user('root'), tx));

    beforeEach(async () => {
      await migrateTestDatabase(app().container);
      await cover();
      store = await app().resolve(DbAssignmentStore);
    });

    it('rebuilds role relations at T from current rows and row history, expiry and null kept apart, without a gap', () =>
      frozen(async (clock, start) => {
        const numeric = '42';
        const uuid = randomUUID();
        // An instant with milliseconds: the column must keep them, or the history would not match the row.
        const aliceUntil = new Date(start + 2537);
        await assign(user('alice'), 'editor', { type: 'project', id: 'p1' }, aliceUntil);
        const bob = await assign(user('bob'), 'editor', { type: 'project', id: numeric }, undefined, ['x']);
        const set = await assign(G1_MEMBERS, 'editor', { type: 'project', id: 'p1' });
        const member = await assign(user('alice'), 'member', { type: 'group', id: 'g1' });
        const carol = await assign(user('carol'), 'admin', GLOBAL);
        const dave = await assign(user('dave'), 'editor', { type: 'project', id: 'p1' }, new Date(start + 40));
        const erin = await assign(user(uuid), 'editor', { type: 'project', id: uuid });
        await inTx((tx) => store.revoke(erin.id, user('root'), tx));
        await inTx((tx) => store.update(bob.id, { tags: ['y'] }, user('root'), tx));
        clock.tick(3 * WINDOW);
        const T = new Date();
        clock.tick(3 * WINDOW);

        const c = new AssignmentRowContributor();
        const reads = async () => {
          const layouts = new Map<ChangeKind, KindLayout>([['assignment', c.layout]]);
          const view = await trailReplay(new TrailChangeReaders().reader(), layouts).history(T, ['assignment'], { maxChanges: 1000, maxKeys: 1000, window: { beforeMs: WINDOW, afterMs: WINDOW } });
          const s = new HistoricalTupleSource(rolesIR(), T, [c], view, rowKeyState);
          const out = {
            p1: await collect(s.read({ type: 'project', id: 'p1' }, 'role__editor')),
            numeric: await collect(s.read({ type: 'project', id: numeric }, 'role__editor')),
            uuid: await collect(s.read({ type: 'project', id: uuid }, 'role__editor')),
            admin: await collect(s.read(GLOBAL_OBJECT, 'role__admin')),
            g1: await collect(s.read({ type: 'group', id: 'g1' }, 'role__member')),
            alice: await collect(s.reverse(user('alice'), 'role__editor', 'project')),
            set: await collect(s.reverse({ type: 'group', id: 'g1', relation: 'role__member' }, 'role__editor', 'project')),
            carol: await collect(s.reverse(user('carol'), 'role__admin', GLOBAL_TYPE)),
          };
          return { out, reads: s.reads };
        };
        const atT = { p1: ['group:g1#role__member', 'user:alice'], numeric: ['user:bob'], uuid: [], admin: ['user:carol'], g1: ['user:alice'], alice: ['project:p1'], set: ['project:p1'], carol: ['$global:$global'] };
        expect((await reads()).out).to.deep.equal(atT);

        await inTx((tx) => store.update(bob.id, { expiresAt: new Date(Date.now() + 12_345) }, user('root'), tx));
        await inTx((tx) => store.revoke(set.id, user('root'), tx));
        await inTx((tx) => store.revoke(carol.id, user('root'), tx));
        await assign(user('carol'), 'admin', GLOBAL, new Date(Date.now() + 60_000));
        await assign(user('frank'), 'editor', { type: 'project', id: 'p1' });
        await inTx((tx) => store.update(member.id, { tags: ['z'] }, user('root'), tx));
        await inTx((tx) => store.revoke(dave.id, user('root'), tx));
        // Alice's assignment has expired by now and was live at T: the current read must keep expired rows.
        clock.setSystemTime(aliceUntil.getTime() + WINDOW);

        const replayed = await reads();
        expect(replayed.out).to.deep.equal(atT);
        expect(replayed.reads.filter((r) => r.origin === 'gap')).to.deep.equal([]);
        expect(replayed.reads.filter((r) => r.origin === 'history').map((r) => r.key)).to.include.members([bob.id, set.id, carol.id, member.id, dave.id]);
      }));

    it('9: an assignment that expired after the decision still allows it, one expired before it denies it', () =>
      frozen(async (clock, start) => {
        const ir = rolesIR(EDIT, PUBLISHED);
        const until = new Date(start + 1500);
        await assign(user('ann'), 'editor', { type: 'project', id: 'e1' }, until);
        const benUntil = new Date(start + 50);
        await assign(user('ben'), 'editor', { type: 'project', id: 'e2' }, benUntil);
        clock.tick(4 * WINDOW);
        const allowed = await recordOf(ir, 'ann', 'project:edit', 'e1', true);
        const denied = await recordOf(ir, 'ben', 'project:edit', 'e2', false);
        // The engine judges expiry at the caller's env.now, the record's `at`.
        const asOf = await recordOf(ir, 'ben', 'project:edit', 'e2', true, { env: { now: new Date(benUntil.getTime() - 10) } });
        clock.setSystemTime(until.getTime() + WINDOW);
        expect(await replayDecision(allowed, trailDeps(ir))).to.deep.include({ replay: 'faithful', outcome: { recorded: 'allow', replayed: 'allow' } });
        expect(await replayDecision(denied, trailDeps(ir))).to.deep.include({ replay: 'faithful', outcome: { recorded: 'deny', replayed: 'deny' } });
        expect(await replayDecision(asOf, trailDeps(ir))).to.deep.include({ replay: 'faithful', outcome: { recorded: 'allow', replayed: 'allow' } });
        expect((await replayDecision({ ...denied, allowed: true }, trailDeps(ir))).replay).to.equal('divergent');
      }));

    // PostgreSQL keeps 'infinity' in a timestamp, which the authz-rbac stores read as unreadable, never as a live grant.
    it('reads an assignment whose expiry the driver cannot read as unreadable in the history, never as no expiry', async () => {
      for (const expiry of ['infinity', '-infinity']) {
        const grant = await assign(user('ivy'), 'editor', { type: 'project', id: expiry });
        await modelDriver(AssignmentRecord).schema().raw(`UPDATE ${AUTHZ_ASSIGNMENT_TABLE} SET expires_at = '${expiry}' WHERE id = '${grant.id}'`, []);
        const image = (await historyOf(AssignmentRecord).current([String(grant.id)])).get(String(grant.id));

        expect(image?.expires_at, expiry).to.not.equal(null);
        expect(() => new AssignmentRowContributor().subjectAt(image, new Date('2026-06-01T00:00:00Z')), expiry).to.throw(StoreUnreadable);
      }
    });

    // A forgotten row's events keep no image: the reader hands them on with image and before null.
    it('reads a grant whose history was forgotten after T as a gap: the decision is unreplayable, never denied', () =>
      frozen(async (clock) => {
        const ir = rolesIR(EDIT, PUBLISHED);
        const grant = await assign(user('gil'), 'editor', { type: 'project', id: 'f1' });
        clock.tick(4 * WINDOW);
        const allowed = await recordOf(ir, 'gil', 'project:edit', 'f1', true);
        clock.tick(4 * WINDOW);
        await inTx((tx) => store.revoke(grant.id, user('root'), tx));
        expect(await historyOf(AssignmentRecord).forget(grant.id)).to.be.above(0);
        const report = await replayDecision(allowed, trailDeps(ir));
        expect(report.replay).to.equal('unreplayable');
        expect(report.reads.filter((r) => r.origin === 'gap').map((r) => [r.kind, /holds no grant/.test(r.reason ?? '')])).to.deep.include(['assignment', true]);
      }));

    it('reads an in-place update that moved a grant after T as unreplayable, never as the grant on either scope', () =>
      frozen(async (clock) => {
        const ir = rolesIR(EDIT, PUBLISHED);
        const g = await assign(user('mo'), 'editor', { type: 'project', id: 'm1' });
        clock.tick(4 * WINDOW);
        const allowed = await recordOf(ir, 'mo', 'project:edit', 'm1', true);
        const denied = await recordOf(ir, 'mo', 'project:edit', 'm2', false);
        clock.tick(4 * WINDOW);
        // A model write the capture records, as an application's own move of a grant would be.
        await AssignmentRecord.update({ scope_id: 'm2' }).where('id', g.id);
        expect((await historyOf(AssignmentRecord).of(g.id)).map((e) => [e.op, [...e.changed]])).to.deep.equal([
          ['insert', []],
          ['update', ['scope_id']],
        ]);
        expect((await replayDecision(allowed, trailDeps(ir))).replay).to.equal('unreplayable');
        expect((await replayDecision(denied, trailDeps(ir))).replay).to.equal('unreplayable');
      }));

    it('3: a caveat over a captured scope attribute replays by the inputs hash; without the capture it is unreplayable, naming it', () =>
      frozen(async (clock) => {
        const ir = rolesIR(EDIT, PUBLISHED);
        await assign(user('cid'), 'editor', { type: 'project', id: 's1' });
        clock.tick(4 * WINDOW);
        const read = [{ ref: { type: 'project', id: 's1' }, path: '', value: { status: 'published' } }];
        const captured = await recordOf(ir, 'cid', 'project:publish', 's1', true, { captureInputs: true, attributes: read });
        const blind = await recordOf(ir, 'cid', 'project:publish', 's1', true, { attributes: read });
        clock.tick(4 * WINDOW);
        expect(await replayDecision(captured, trailDeps(ir))).to.deep.include({ replay: 'faithful', evidence: 'inputs-hash' });
        const report = await replayDecision(blind, trailDeps(ir));
        expect(report.replay).to.equal('unreplayable');
        expect(report.missing.map((m) => m.input)).to.include('scope.project.status');
      }));

    it('replays a decision logged under the IR from before the role prefix as unreplayable, naming the read, and one logged after it as faithful', () =>
      frozen(async (clock) => {
        const before = rolesIR({ edit: { computed: 'editor' } }, {}, '');
        const after = rolesIR({ edit: { computed: 'role__editor' } });
        await assign(user('dot'), 'editor', { type: 'project', id: 'x1' });
        clock.tick(4 * WINDOW);
        const old = await recordOf(before, 'dot', 'project:edit', 'x1', true);
        const current = await recordOf(after, 'dot', 'project:edit', 'x1', true);
        clock.tick(4 * WINDOW);
        const gap = await replayDecision(old, trailDeps(before));
        expect(gap.replay).to.equal('unreplayable');
        expect(gap.reads.filter((r) => r.origin === 'gap').map((r) => r.reason)).to.deep.equal(['project:x1#editor has no parts to be rebuilt from']);
        expect(await replayDecision(current, trailDeps(after))).to.deep.include({ replay: 'faithful', outcome: { recorded: 'allow', replayed: 'allow' } });
      }));

    it('replays a logged decision through AuthzDecisionReplay with the parts this subpath registers', () =>
      frozen(async (clock) => {
        const ir = rolesIR(EDIT, PUBLISHED);
        await recordPolicyVersion(policyHash(ir), canonicalize(ir));
        const grant = await assign(user('eve'), 'editor', { type: 'project', id: 'd1' });
        clock.tick(4 * WINDOW);
        const record = await recordOf(ir, 'eve', 'project:edit', 'd1', true);
        const errors: unknown[] = [];
        await new DbDecisionLog({ error: (e: unknown) => void errors.push(e) }).write([record]);
        expect(errors).to.deep.equal([]);
        clock.tick(4 * WINDOW);
        await inTx((tx) => store.revoke(grant.id, user('root'), tx));
        const report = await DI.resolve(DecisionReplay).replay(record.id);
        expect(report).to.deep.include({ replay: 'faithful', evidence: 'outcome', outcome: { recorded: 'allow', replayed: 'allow' } });
        expect(report?.reads.map((r) => [r.kind, r.key, r.origin])).to.deep.include(['assignment', grant.id, 'history']);
      }));
  });
}
