import 'mocha';
import { expect } from 'chai';
import { AUTHZ_POLICY_TABLE, abacRelation } from '@spinajs/authz-abac';
import { replayDecision, storedPolicyName } from '@spinajs/authz-ir';
import type { PolicyIR, StoredPlaceholder } from '@spinajs/authz-ir';
import { DI } from '@spinajs/di';
import { MemoryChangeReader } from '@spinajs/replay/testing';

import * as abac from '../../src/abac/index.js';
import { policyOfRow } from '../../src/abac/rows.js';
import { RowSplicers } from '../../src/index.js';
import { depsOf, policyRow, recordOf, storedIR } from '../support/abac.js';

const { PolicyRowSplicer } = abac;
const EXPIRY = new Date('2031-01-01T00:00:00.123Z');

describe('@spinajs/authz-replay/abac: PolicyRowSplicer', () => {
  it('is the one export of the subpath, a row splicer of the policy kind kept in authz_policy', () => {
    expect(Object.keys(abac)).to.deep.equal(['PolicyRowSplicer']);
    // getRegisteredTypes answers null for a token nothing is registered under, and chai's include passes on null.
    expect(DI.getRegisteredTypes(RowSplicers) ?? []).to.include(PolicyRowSplicer);
    const { kind, layout } = new PolicyRowSplicer();
    expect([kind, layout.kind, layout.entities(), layout.keyOf(AUTHZ_POLICY_TABLE, 'p1'), layout.rowOf('p1')]).to.deep.equal(['policy', 'policy', [AUTHZ_POLICY_TABLE], 'p1', { entity: AUTHZ_POLICY_TABLE, id: 'p1' }]);
  });

  it('locates a store in the permit and deny relations of each permission', () => {
    const ir = storedIR(['db']);
    const name = storedPolicyName('abac', 'db');
    for (const permission of ['doc:read', 'doc:write']) {
      for (const side of ['permit', 'deny'] as const) {
        expect(ir.types.doc.permissions[abacRelation(side, permission)]).to.deep.equal({ opaque: name });
        expect(new PolicyRowSplicer().locate(name, 'doc', abacRelation(side, permission), ir)).to.deep.equal({ model: 'abac', store: 'db', permission, side, type: 'doc' });
      }
    }
    expect(new PolicyRowSplicer().locate(name, 'doc', 'perm_doc_read', ir)).to.equal(undefined);
    expect(new PolicyRowSplicer().locate('abac scope of policy p', 'doc', abacRelation('permit', 'doc:read'), ir)).to.equal(undefined);
    // Two permissions that share a relation leave the placeholder to neither.
    const shared = { ...ir, permissions: { ...ir.permissions, 'doc.read': ir.permissions['doc:read'] } };
    expect(new PolicyRowSplicer().locate(name, 'doc', abacRelation('permit', 'doc:read'), shared)).to.equal(undefined);
  });

  describe('policyOfRow', () => {
    it('reads the policy recordToPolicy reads from the row, a date as SQL or ISO text, a JSON column as text or parsed', () => {
      const scoped = policyRow({ id: 'scoped', permissions: '["doc:write"]', resource_types: '["doc"]', principal_types: '["user"]', scope_type: 'org', scope_id: 'o1', condition: '{"attr":"resource.status","eq":"open"}', reason: 'r', priority: 7, expires_at: '2031-01-01 00:00:00.123' });
      expect(policyOfRow(scoped)).to.deep.equal({ policy: { id: 'scoped', effect: 'permit', permissions: ['doc:write'], resourceTypes: ['doc'], principalTypes: ['user'], scope: { type: 'org', id: 'o1' }, when: { attr: 'resource.status', eq: 'open' }, reason: 'r', priority: 7, expiresAt: EXPIRY, source: 'db' } });
      expect(policyOfRow(policyRow({ id: 'any-org', scope_type: 'org', expires_at: EXPIRY.toISOString() }))).to.deep.equal({ policy: { id: 'any-org', effect: 'permit', permissions: ['doc:read'], scope: { type: 'org' }, expiresAt: EXPIRY, source: 'db' } });
      expect(policyOfRow(policyRow({ id: 'parsed', permissions: ['doc:read'] }))).to.deep.equal({ policy: { id: 'parsed', effect: 'permit', permissions: ['doc:read'], source: 'db' } });
    });

    it('names a JSON column that does not parse, a bare string and an expiry that is no datetime', () => {
      expect(policyOfRow(policyRow({ id: 'x', permissions: '{not json' }))).to.deep.equal({ unreadable: 'authz_policy: a row holds a JSON column that does not parse (permissions: "{not json")' });
      // The text of hydrateRecords, which names what the model's JSON converter handed back: the parsed string.
      expect(policyOfRow(policyRow({ id: 'x', condition: '"bare"' }))).to.deep.equal({ unreadable: 'authz_policy: a row holds a JSON column that does not parse (condition: "bare")' });
      // hydrateRecords' text for an unreadable expiry.
      expect(policyOfRow(policyRow({ id: 'x', expires_at: 'soon' }))).to.deep.equal({ unreadable: 'authz_policy: the expires_at of policy "x" is not a datetime the store can read' });
      expect(policyOfRow(null)).to.deep.equal({ unreadable: 'authz_policy: a row image is not an object' });
    });
  });

  describe('splice', () => {
    const placeholder = (permission: string, side: 'permit' | 'deny'): StoredPlaceholder => ({ model: 'abac', store: 'db', permission, side });
    const known = (id: string, over: Readonly<Record<string, unknown>> = {}) => ({ key: id, state: { known: true, value: policyRow({ id, ...over }), origin: 'current' } as const });
    const readOpen = known('doc-open', { condition: '{"attr":"resource.status","eq":"open"}' });
    const writeAdmin = known('doc_open', { permissions: '["doc:write"]', principal_types: '["admin"]' });
    const plain = known('plain');

    it('makes policies whose caveat names collide unknown, never one standing in for the other', () => {
      const spliced = new PolicyRowSplicer().splice(placeholder('doc:read', 'permit'), [readOpen, writeAdmin, plain], storedIR(['db']));
      expect(spliced.term).to.deep.equal({ union: [{ intersection: [] }, { opaque: 'abac policy doc-open' }, { opaque: 'abac policy doc_open' }] });
      expect(spliced.caveats).to.not.have.property('abac_doc_open');
    });

    it('makes a policy unknown when its caveat name means something else in the stored IR', () => {
      const ir = storedIR(['db']);
      ir.caveats.abac_doc_open = { params: { 'env.region': 'string' }, expr: { attr: 'env.region', eq: 'eu' } };
      const spliced = new PolicyRowSplicer().splice(placeholder('doc:read', 'permit'), [readOpen, plain], ir);
      expect(spliced.term).to.deep.equal({ union: [{ intersection: [] }, { opaque: 'abac policy doc-open' }] });
      expect(spliced.caveats).to.deep.equal({});
    });

    it('makes a gap, an image that no longer loads and a row that does not parse unknown on both sides of every permission', () => {
      const items = [plain, { key: 'drift', state: { known: false, reason: 'a write outside the stream' } as const }, known('broken', { effect: null }), known('garbled', { permissions: '{not json' })];
      const unknown = [{ opaque: 'abac policy drift' }, { opaque: 'abac policy broken' }, { opaque: 'abac policy garbled' }];
      const splicer = new PolicyRowSplicer();
      const ir = storedIR(['db']);
      expect(splicer.splice(placeholder('doc:read', 'permit'), items, ir).term).to.deep.equal({ union: [{ intersection: [] }, ...unknown] });
      expect(splicer.splice(placeholder('doc:write', 'deny'), items, ir)).to.deep.include({ term: { union: unknown } });
    });

    it('keeps the placeholder when the stored policies do not compile against the IR', () => {
      const items = [plain, known('stray', { permissions: '["invoice:read"]' })];
      expect(new PolicyRowSplicer().splice(placeholder('doc:read', 'permit'), items, storedIR(['db']))).to.deep.equal({ term: { opaque: storedPolicyName('abac', 'db') } });
    });
  });

  it('leaves a store without coverage unreplayable, naming the policy kind', async () => {
    const ir = storedIR(['memory']);
    const record = await recordOf(ir, 'm1', true);
    const uncovered = await replayDecision(record, depsOf(ir, new MemoryChangeReader()));
    expect(uncovered.replay).to.equal('unreplayable');
    expect(uncovered.missing.map((m) => [m.input, m.key])).to.deep.include(['policy', 'policy:memory']);

    const covered = await replayDecision(record, depsOf(ir, new MemoryChangeReader().cover(AUTHZ_POLICY_TABLE, new Date(0))));
    expect(covered.replay).to.equal('unreplayable');
    expect(covered.missing.map((m) => [m.input, m.key])).to.deep.include(['opaque', storedPolicyName('abac', 'memory')]);
  });
});

describe('@spinajs/authz-replay/abac: PolicyRowSplicer on a permission of several types', () => {
  const placeholder = storedPolicyName('abac', 'db');
  const permit = abacRelation('permit', 'fs:read');
  const ir: PolicyIR = {
    version: 1,
    types: { fs: { relations: {}, permissions: { [permit]: { opaque: placeholder } } }, file: { relations: {}, permissions: { [permit]: { opaque: placeholder } } } },
    permissions: { 'fs:read': { type: 'fs', relation: permit, also: { file: permit }, list: false, source: { origin: 'test' } } },
    caveats: {},
    combine: { default: { algorithm: 'deny-overrides' } },
    principal: { ceiling: false, delegation: false, ancestry: 'parent', roles: {} },
    opaque: [],
  };

  it('locates the placeholder on every bound type and names that type', () => {
    expect(new PolicyRowSplicer().locate(placeholder, 'file', permit, ir)).to.deep.equal({ model: 'abac', store: 'db', permission: 'fs:read', side: 'permit', type: 'file' });
    expect(new PolicyRowSplicer().locate(placeholder, 'dir', permit, ir)).to.equal(undefined);
  });

  it('splices the policies of the type the placeholder sits on', () => {
    const s = new PolicyRowSplicer();
    const items = [{ key: 'p1', state: { known: true as const, value: policyRow({ id: 'p1', permissions: '["fs:read"]', resource_types: '["file"]' }), origin: 'current' as const } }];
    expect(s.splice({ model: 'abac', store: 'db', permission: 'fs:read', side: 'permit', type: 'file' }, items, ir).term).to.deep.equal({ intersection: [] });
    expect(s.splice({ model: 'abac', store: 'db', permission: 'fs:read', side: 'permit', type: 'fs' }, items, ir).term).to.deep.equal({ priority: [] });
  });
});
