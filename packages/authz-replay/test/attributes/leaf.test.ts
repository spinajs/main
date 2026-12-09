import 'mocha';
import { expect } from 'chai';

import { AttributeHistoryContributors } from '@spinajs/authz-ir';
import type { ReplayChange } from '@spinajs/authz-ir';
import { ScopeAttributeRecord, attributeChangeKey, scopeAttributeId } from '@spinajs/authz-orm/scope-attributes';
import { DI } from '@spinajs/di';
import { historyOf } from '@spinajs/orm-history';

import { leafChange, leafImage } from '../../src/attributes/leaf.js';
import { RowAttributeContributors, ScopeAttributeRowContributor } from '../../src/index.js';

const ID = scopeAttributeId('org', 'o1', 'limits.max');
const row = (o: Record<string, unknown> = {}): Record<string, unknown> => ({ id: ID, scope_type: 'org', scope_id: 'o1', path: 'limits.max', value_json: '20', value_text: '20', value_num: 20, updated_by: 'user:alice', updated_at: '2026-11-25T10:00:00.000Z', ...o });
const change = (o: Partial<ReplayChange>): ReplayChange => ({ seq: 7, at: new Date('2026-11-25T10:00:00.000Z'), kind: 'attribute', op: 'add', key: ID, payload: null, before: null, traceId: null, ...o });
const LEAF = { scope: 'org:o1', path: 'limits.max', value: 20 };

describe('authz_scope_attribute rows as leaves', () => {
  it('reads the leaf a row image holds', () => {
    expect(leafImage(row())).to.deep.equal(LEAF);
    expect(leafImage(row({ value_json: '"gold"' }))).to.deep.equal({ ...LEAF, value: 'gold' });
    expect(leafImage(row({ value_json: 'true' }))).to.deep.equal({ ...LEAF, value: true });
    expect(leafImage(row({ value_json: '"20"' }))).to.deep.equal({ ...LEAF, value: '20' });
  });

  it('names a type-level node, $global among them, by its type', () => {
    expect(leafImage(row({ scope_type: '$global', scope_id: '' }))).to.deep.equal({ ...LEAF, scope: '$global' });
  });

  it('leaves the value out where value_json is not the JSON text of a scalar (a masked or hashed column among them), which the check reads as a gap', () => {
    for (const value_json of ['{', '[1]', '{"a":1}', 'null', null, 3, true, '***', 'q0xHh3mV-_hashed']) expect(leafImage(row({ value_json }))).to.deep.equal({ scope: 'org:o1', path: 'limits.max' });
  });

  it('names no leaf for an image without its scope or path', () => {
    for (const image of [null, 'org:o1', [], { path: 'limits.max' }, row({ scope_id: null }), row({ path: 7 })]) expect(leafImage(image)).to.equal(undefined);
  });

  it('turns both images of a change into leaves, and an image it cannot read into null', () => {
    const removed = change({ op: 'remove', payload: row(), before: row() });
    expect(leafChange(removed)).to.deep.equal({ ...removed, payload: LEAF, before: LEAF });
    expect(leafChange(change({ op: 'add', payload: row() }))).to.deep.include({ payload: LEAF, before: null });
    expect(leafChange(change({ op: 'remove', payload: null, before: null }))).to.deep.include({ payload: null, before: null });
  });
});

describe('ScopeAttributeRowContributor', () => {
  const c = new ScopeAttributeRowContributor();

  it('keys a leaf by its row id, which is not the lane L changelog key', () => {
    expect(c.key({ type: 'org', id: 'o1' }, 'limits.max')).to.equal(ID);
    expect(c.key({ type: '$global' }, 'tier')).to.equal(scopeAttributeId('$global', '', 'tier'));
    expect(c.key({ type: 'org', id: 'o1' }, 'limits.max')).not.to.equal(attributeChangeKey({ type: 'org', id: 'o1' }, 'limits.max'));
  });

  it('lays its kind out in one table, keyed as the row id', () => {
    expect(c.layout.entities()).to.deep.equal(['authz_scope_attribute']);
    expect(c.layout.keyOf('authz_scope_attribute', ID)).to.equal(c.key({ type: 'org', id: 'o1' }, 'limits.max'));
    expect(c.layout.rowOf(ID)).to.deep.equal({ entity: 'authz_scope_attribute', id: ID });
  });

  it('projects a change as leafChange does', () => {
    const removed = change({ op: 'remove', payload: row(), before: row() });
    expect(c.project(removed)).to.deep.equal(leafChange(removed));
  });

  it('is the one row attribute contributor, under the token of authz-replay and not under the lane L token', () => {
    const all = DI.resolve(Array.ofType(RowAttributeContributors)).filter((x) => x instanceof RowAttributeContributors);
    expect(all.map((x) => [x.constructor.name, x.kind])).to.deep.equal([['ScopeAttributeRowContributor', 'attribute']]);
    expect(c).not.to.be.instanceOf(AttributeHistoryContributors);
  });

  it('registers the record for history at import', () => {
    expect(() => historyOf(ScopeAttributeRecord)).not.to.throw();
  });

  it('reads a node wider than the columns as empty, without SQL', async () => {
    expect(await c.current({ type: 't'.repeat(65), id: 'x' })).to.deep.equal([]);
    expect(await c.current({ type: 'org', id: 'i'.repeat(65) })).to.deep.equal([]);
  });
});
