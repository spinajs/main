import type { DecisionRecord } from '@spinajs/authz';
import { policyHash } from '@spinajs/authz-ir';
import type { PolicyIR } from '@spinajs/authz-ir';
import type { Orm, OrmDriver } from '@spinajs/orm';

export const SILENT = { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'trace', target: 'Empty' }] };

/** One sqlite database that the authz connections name, and the trail entry the package config of src/config sets. */
export const TEST_CONFIG = {
  logger: SILENT,
  db: {
    DefaultConnection: 'sqlite',
    Connections: [
      { Driver: 'orm-driver-sqlite', Name: 'sqlite', Filename: ':memory:' },
      { Driver: 'orm-driver-sqlite', Name: 'spare', Filename: ':memory:' },
    ],
    Aliases: { authz: 'sqlite', 'authz-audit': 'sqlite' },
    StrictTableCheck: false,
    MigrationCheck: 'off',
  },
  // A test app reads no package config: the entry src/config/authz-replay.ts declares, repeated.
  audit: { trails: { 'authz-state': { table: 'authz_state_history', connection: 'authz', retentionDays: 400 } } },
};

export const T = new Date('2026-11-17T12:00:00.000Z');

/** `doc:edit` is the editors of a doc, held by the tuples of one store. */
export function irOf(): PolicyIR {
  return {
    version: 1,
    types: {
      user: { relations: {}, permissions: {} },
      doc: { relations: { editor: { allowed: ['user'], source: { kind: 'tuples', store: 'test' } } }, permissions: { edit: { computed: 'editor' } } },
    },
    permissions: { 'doc:edit': { type: 'doc', relation: 'edit', list: false, source: { origin: 'test' } } },
    caveats: {},
    combine: { default: { algorithm: 'deny-overrides' } },
    principal: { ceiling: false, delegation: false, ancestry: 'parent', roles: {} },
    opaque: [],
  };
}

/** user:u1 allowed to edit doc:d1 at T under the policy of `irOf`. */
export function decisionOf(over: Partial<DecisionRecord> = {}): DecisionRecord {
  return {
    id: '0190c5f0-0000-7000-8000-000000000001',
    at: T.toISOString(),
    loggedAt: T.toISOString(),
    durationMs: 5,
    domain: 'root',
    principal: 'user:u1',
    permission: 'doc:edit',
    resource: { type: 'doc', id: 'd1' },
    allowed: true,
    cached: false,
    policyHash: policyHash(irOf()),
    modelVersions: {},
    inputsHash: 'h',
    facts: { principal: { type: 'user', id: 'u1' } },
    ...over,
  };
}

export function driverOf(orm: Orm, name: string): OrmDriver {
  const driver = orm.Connections.get(name);
  if (driver === undefined) throw new Error(`no connection ${name}`);
  return driver;
}
