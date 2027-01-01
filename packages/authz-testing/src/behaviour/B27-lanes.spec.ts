import assert from 'node:assert/strict';

import { GLOBAL, SYSTEM } from '@spinajs/authz';

import { userPrincipal } from '../principals.js';
import { combine, extension, ref, role, staticModel } from './dsl.js';
import { versionAs, versionChanged } from './lane.js';
import { exec } from './model-steps.js';
import type { DoStep, World } from './types.js';

const alice = userPrincipal('alice');
const f1 = ref('file', 'f1');

// rbac decides; m1 never votes and is there to observe invalidate().
const storeWorld: World = {
  permissions: ['file:read', 'file:write'],
  principals: { alice },
  combine: combine('deny-overrides', 'rbac', 'm1'),
  models: [staticModel('m1')],
  rbac: { roles: [role('editor', ['file:read', 'file:write'])] },
};

const GRANT = { kind: 'assignment.grant', subject: { type: 'user', id: 'alice' }, role: 'editor', scope: GLOBAL } as const;
const BROKEN = { kind: 'assignment.grant', subject: { type: 'user', id: 'alice' }, role: 'ghost', scope: GLOBAL } as const;

const invalidated = (expected: boolean): DoStep => ({
  note: `m1 ${expected ? 'was' : 'was not'} invalidated`,
  do: (ctx) => assert.equal(ctx.staticModel('m1').invalidations.length > 0, expected, `m1 invalidations ${JSON.stringify(ctx.staticModel('m1').invalidations)}`),
});

const write = { check: { as: 'alice', permission: 'file:write', resource: f1 } } as const;

export const B27Lanes = extension('B27', [
  {
    name: 'store',
    facets: ['engine', 'rbac', 'store', 'bus', 'admin', 'cache'],
    lanes: ['L2'],
    note: 'Stores write only inside an AuthzAdmin transaction (design §6.6.2, §9.2); the tags of the change are not asserted (D-F5-4).',
    world: storeWorld,
    cases: [
      {
        name: 'a store write bumps authz_version(domain), publishes after commit and drops cached decisions and model entries',
        steps: [{ ...write, expect: { allowed: false } }, versionAs('v'), exec(SYSTEM, [GRANT], 'ok'), versionChanged('v', true), { published: { tags: [], count: 1 } }, invalidated(true), { ...write, expect: { allowed: true } }],
      },
      {
        name: 'a batch that fails rolls back: no version bump, nothing published',
        steps: [versionAs('v'), exec(SYSTEM, [GRANT, BROKEN], { failsAt: 1 }), versionChanged('v', false), { published: { tags: [], count: 0 } }, { ...write, expect: { allowed: false } }],
      },
    ],
  },
]);
