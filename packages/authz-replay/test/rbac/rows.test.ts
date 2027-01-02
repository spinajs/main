import 'mocha';
import { expect } from 'chai';
import { GLOBAL } from '@spinajs/authz';
import { HistoricalTupleSource, StoreUnreadable, TupleSourceGap, storedPolicyName } from '@spinajs/authz-ir';
import type { CurrentItem, KeyState, ObjectRef, ReplayChange, TupleSubjectRef } from '@spinajs/authz-ir';
import { rbacDenyRelation } from '@spinajs/authz-rbac';
import { DI } from '@spinajs/di';
import { MemoryChangeReader } from '@spinajs/replay/testing';

import { RowContributors, RowSplicers, trailReplay } from '../../src/index.js';
import * as rbac from '../../src/rbac/index.js';
import { AssignmentRowContributor, RuleRowSplicer } from '../../src/rbac/index.js';
import { ASSIGNMENTS, rolesIR, rulesIR } from '../support/rbac.js';

const T = new Date('2026-11-17T12:00:00.000Z');

const grantRow = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: 'a1',
  subject_type: 'user',
  subject_id: 'u1',
  subject_role: '',
  subject_key: 'user:u1',
  role: 'editor',
  scope_type: 'project',
  scope_id: 'p1',
  tags: '',
  expires_at: null,
  granted_by: 'user:root',
  source: 'db',
  created_at: '2026-11-17T11:00:00.000Z',
  ...over,
});

const changeOf = (seq: number, payload: unknown, before: unknown = null): ReplayChange => ({ seq, at: T, kind: 'assignment', op: 'add', key: 'a1', payload, before, traceId: null });

const MIN = 60_000;
const ms = (offset: number): Date => new Date(T.getTime() + offset);
const failure = (p: Promise<unknown>): Promise<unknown> => p.then(() => undefined, (e: unknown) => e);

async function subjectsOf(it: AsyncIterable<TupleSubjectRef>): Promise<string[]> {
  const out: string[] = [];
  for await (const s of it) out.push(s.id);
  return out;
}

describe('the rbac subpath', () => {
  it('exports and registers its two row parts, each over its own table', () => {
    expect(Object.keys(rbac).sort()).to.deep.equal(['AssignmentRowContributor', 'RuleRowSplicer']);
    // getRegisteredTypes answers null for a token nothing is registered under, and chai's include passes on null.
    expect(DI.getRegisteredTypes(RowContributors) ?? []).to.include(AssignmentRowContributor);
    expect(DI.getRegisteredTypes(RowSplicers) ?? []).to.include(RuleRowSplicer);
    const c = new AssignmentRowContributor();
    const s = new RuleRowSplicer();
    expect([c.kind, c.layout.entities(), s.kind, s.layout.entities()]).to.deep.equal(['assignment', ['authz_assignment'], 'rule', ['authz_rule']]);
    expect([c.serves(ASSIGNMENTS), c.serves({ kind: 'tuples', store: 'authz_rebac_tuple' })]).to.deep.equal([true, false]);
  });
});

describe('AssignmentRowContributor over row images', () => {
  const c = new AssignmentRowContributor();

  it('names role relations role__<role>, a subject set <scope>#role__<role>, and GLOBAL $global:$global', () => {
    const set = grantRow({ id: 'a2', subject_type: 'group', subject_id: 'g1', subject_role: 'member', subject_key: 'group:g1#member' });
    expect(c.edges({ ...changeOf(8, set), key: 'a2' })).to.deep.equal([{ key: 'a2', object: { type: 'project', id: 'p1' }, relation: 'role__editor', subject: { type: 'group', id: 'g1', relation: 'role__member' } }]);
    const global = grantRow({ role: 'admin', scope_type: GLOBAL.type, scope_id: '' });
    expect(c.edges(changeOf(9, null, global))).to.deep.equal([{ key: 'a1', object: { type: '$global', id: '$global' }, relation: 'role__admin', subject: { type: 'user', id: 'u1' } }]);
  });

  it('reads a relation of the store without the prefix as a gap, never as an empty set', async () => {
    expect(c.parts('project', 'role__editor')).to.equal(undefined);
    expect(c.parts('project', 'editor')).to.deep.equal([]);
    expect(await c.current({ type: 'project', id: 'p1' }, 'editor')).to.deep.equal([]);
    expect(await c.currentReverse({ type: 'group', id: 'g1', relation: 'member' }, 'role__editor', 'project')).to.deep.equal([]);
  });

  it('judges liveness at T on the expires_at text: no expiry, or one strictly after T', () => {
    const until = new Date(T.getTime() + 1000).toISOString();
    expect(c.subjectAt(grantRow(), T)).to.deep.equal({ type: 'user', id: 'u1' });
    expect(c.subjectAt(grantRow({ expires_at: until }), T)).to.deep.equal({ type: 'user', id: 'u1' });
    expect(c.subjectAt(grantRow({ expires_at: until }), new Date(T.getTime() + 1000))).to.equal(undefined);
  });

  it('reads a change or an image it cannot decode as unreadable, never as a grant that is absent or not live', () => {
    const broken = grantRow({ subject_id: undefined });
    expect(() => c.edges(changeOf(7, broken, broken))).to.throw(StoreUnreadable, /assignment change seq 7/);
    expect(() => c.subjectAt(broken, T)).to.throw(StoreUnreadable);
    expect(() => c.subjectAt(grantRow({ expires_at: 'not an instant' }), T)).to.throw(StoreUnreadable);
    const { expires_at: _masked, ...withoutExpiry } = grantRow();
    expect(() => c.subjectAt(withoutExpiry, T)).to.throw(StoreUnreadable);
  });

  it('refuses a change that moved a grant, so a read at T before it is a recorded gap, never the grant placed', async () => {
    const onScope = (scope_id: string, subject_id = 'u1') => grantRow({ scope_id, subject_id, subject_key: `user:${subject_id}` });
    const put = (seq: number, payload: unknown, before: unknown): ReplayChange => ({ ...changeOf(seq, payload, before), op: 'put' });
    expect(() => c.edges(put(10, onScope('p1'), onScope('p2')))).to.throw(StoreUnreadable, /assignment change seq 10 moved a grant/);
    expect(() => c.edges(put(11, onScope('p1', 'u2'), onScope('p1')))).to.throw(StoreUnreadable, /moved a grant/);
    expect(c.edges(put(12, grantRow({ tags: 'x', expires_at: '2026-12-01T00:00:00.000Z', granted_by: 'user:u9' }), grantRow()))).to.have.length(1);
    // An image that is there but does not decode is unreadable, never absent: the move it may hide stays a gap.
    expect(() => c.edges(put(13, onScope('p2'), grantRow({ expires_at: 'not an instant' })))).to.throw(StoreUnreadable, /assignment change seq 13 holds no grant/);
    expect(() => c.edges(put(14, grantRow({ expires_at: 'not an instant' }), onScope('p2')))).to.throw(StoreUnreadable, /assignment change seq 14 holds no grant/);
    // On p2 at T, then two in-place updates after T, as an application's AssignmentRecord.update({ scope_id }) records them.
    const reader = new MemoryChangeReader().cover('authz_assignment', ms(-60 * MIN)).append([
      { entity: 'authz_assignment', op: 'add', key: 'a1', image: onScope('p2'), at: ms(-30 * MIN) },
      { entity: 'authz_assignment', op: 'put', key: 'a1', image: onScope('p1'), before: onScope('p2'), at: ms(20 * MIN) },
      { entity: 'authz_assignment', op: 'put', key: 'a1', image: onScope('p3'), before: onScope('p1'), at: ms(40 * MIN) },
    ]);
    const rows = new (class extends AssignmentRowContributor {
      override current(object: ObjectRef): Promise<CurrentItem<TupleSubjectRef>[]> {
        return Promise.resolve(object.id === 'p3' ? [{ key: 'a1', image: onScope('p3'), subject: { type: 'user', id: 'u1' } }] : []);
      }
    })();
    const ports = trailReplay(reader, new Map([['assignment', rows.layout]]));
    const limits = { maxChanges: 1000, maxKeys: 1000, window: { beforeMs: 6_000, afterMs: 1_000 }, now: () => ms(60 * MIN).getTime() };
    const s = new HistoricalTupleSource(rolesIR(), T, [rows], await ports.history(T, ['assignment'], limits), ports.keyState);
    for (const id of ['p1', 'p3']) expect(await failure(subjectsOf(s.read({ type: 'project', id }, 'role__editor'))), id).to.be.instanceOf(TupleSourceGap);
    expect(s.reads.map((r) => [r.kind, r.origin, /moved a grant/.test(r.reason ?? '')])).to.deep.equal([
      ['assignment', 'gap', true],
      ['assignment', 'gap', true],
    ]);
  });
});

describe('RuleRowSplicer over row images', () => {
  const s = new RuleRowSplicer();
  const ruleRow = (id: string, kind: string, definition: unknown): { key: string; state: KeyState } => ({
    key: id,
    state: { known: true, value: { id, kind, scope_type: '$global', scope_id: '', definition, expires_at: null, created_by: 'user:root', created_at: '2026-11-17T11:00:00.000Z' }, origin: 'current' },
  });

  it('locates the rule store in the deny relation of each permission', () => {
    const ir = rulesIR();
    const name = storedPolicyName('rbac', 'DbRuleStore');
    for (const permission of ['project:edit', 'project:view']) {
      expect(ir.types.project.permissions[rbacDenyRelation(permission)]).to.deep.equal({ opaque: name });
      expect(s.locate(name, 'project', rbacDenyRelation(permission), ir)).to.deep.equal({ model: 'rbac', store: 'DbRuleStore', permission, side: 'deny' });
    }
    expect(s.locate(name, 'project', 'can_project_edit', ir)).to.equal(undefined);
    expect(s.locate('rbac rule r1', 'project', rbacDenyRelation('project:edit'), ir)).to.equal(undefined);
    const shared = { ...ir, permissions: { ...ir.permissions, 'project.edit': ir.permissions['project:edit'] } };
    expect(s.locate(name, 'project', rbacDenyRelation('project:edit'), shared)).to.equal(undefined);
  });

  it('drops a rule only where the engine would not select it, reading definition as text or as parsed JSON', () => {
    const items: Array<{ key: string; state: KeyState }> = [
      ruleRow('other-type', 'restrict', JSON.stringify({ kind: 'restrict', resourceTypes: ['folder'] })),
      ruleRow('on-type', 'cap', { kind: 'cap', resourceTypes: ['project'] }),
      ruleRow('glob', 'threshold', JSON.stringify({ kind: 'threshold', permissions: ['project:*'], minRole: 'editor' })),
      ruleRow('glob-miss', 'threshold', { kind: 'threshold', permissions: ['folder:*'], minRole: 'editor' }),
      ruleRow('bad-glob', 'threshold', JSON.stringify({ kind: 'threshold', permissions: ['**'], minRole: 'editor' })),
      ruleRow('unreadable', 'threshold', '{not json'),
      { key: 'gone', state: { known: true, value: undefined, origin: 'history' } },
      { key: 'gap', state: { known: false, reason: 'rule gap changed during the replay' } },
    ];
    const at = { model: 'rbac', store: 'DbRuleStore', permission: 'project:edit', side: 'deny' } as const;
    expect(s.splice(at, items, rulesIR()).term).to.deep.equal({ union: ['on-type', 'glob', 'bad-glob', 'unreadable', 'gap'].map((k) => ({ opaque: `rbac rule ${k}` })) });
    expect(s.splice({ ...at, store: 'ConfigRuleStore' }, items, rulesIR()).term).to.deep.equal({ opaque: storedPolicyName('rbac', 'ConfigRuleStore') });
  });
});
