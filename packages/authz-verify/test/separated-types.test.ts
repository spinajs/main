import 'mocha';
import { expect } from 'chai';
import type { PolicyIR } from '@spinajs/authz-ir';

import { RewriteAutomaton, verifyAssertion } from '../src/index.js';

const noSolver = { solver: async () => undefined };
const separated = { kind: 'separated', a: 'doc:read', b: 'doc:op', on: 'same-resource' } as const;

/** Viewers (`viewers` their subject types) read docs; services operate them. */
function docsIR(viewers: string[]): PolicyIR {
  const source = { origin: 'config:authz' };
  const tuples = { kind: 'tuples', store: 'authz_rebac_tuple' } as const;
  return {
    version: 1,
    types: {
      team: { relations: { member: { allowed: ['user'], source: tuples } }, permissions: {} },
      doc: {
        relations: { viewer: { allowed: viewers, source: tuples }, operator: { allowed: ['service'], source: tuples } },
        permissions: { read: { computed: 'viewer' }, op: { computed: 'operator' } },
      },
    },
    permissions: {
      'doc:read': { type: 'doc', relation: 'read', list: false, source },
      'doc:op': { type: 'doc', relation: 'op', list: false, source },
    },
    caveats: {},
    combine: { default: { algorithm: 'deny-overrides' } },
    principal: { ceiling: false, delegation: false, ancestry: 'parent', roles: {} },
    opaque: [],
  };
}

describe('exact separated and the principal types of every path', () => {
  it('is not proved while another subject type of the same holder meets the other permission', async () => {
    const v = await verifyAssertion(docsIR(['user', 'service']), separated, noSolver);
    expect([v.result, v.engine]).to.deep.equal(['unknown', 'bounded']);
  });

  it('is proved where the principal types of the two permissions are disjoint', async () => {
    const v = await verifyAssertion(docsIR(['user', 'team#member']), separated, noSolver);
    expect([v.result, v.engine]).to.deep.equal(['holds', 'exact']);
  });

  it('reads the types every accepting edge admits, through subject sets, recursive arrows and anyone terms', () => {
    const ir = docsIR(['user', 'team#member', 'service:*']);
    const tuples = { kind: 'tuples', store: 'authz_rebac_tuple' } as const;
    ir.types.folder = {
      relations: { parent: { allowed: ['folder'], source: tuples }, ops: { allowed: ['service'], source: tuples } },
      permissions: { view: { union: [{ tupleToUserset: { tupleset: 'parent', computed: 'view' } }, { tupleToUserset: { tupleset: 'parent', computed: 'ops' } }] } },
    };
    ir.types.doc.relations.parent = { allowed: ['folder'], source: tuples };
    ir.types.doc.permissions.deep = { tupleToUserset: { tupleset: 'parent', computed: 'view' } };
    ir.types.doc.permissions.open = { intersection: [] };
    const m = new RewriteAutomaton(ir);
    const of = (relation: string): [string[], boolean] => {
      const got = m.acceptedTypes(`doc#${relation}`);
      return [[...got.types].sort(), got.anyone];
    };
    expect([of('read'), of('op'), of('open'), of('deep')]).to.deep.equal([
      [['service', 'user'], false],
      [['service'], false],
      [[], true],
      [['service'], false],
    ]);
  });
});
