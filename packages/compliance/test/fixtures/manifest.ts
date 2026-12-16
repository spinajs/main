import { canonicalize, policyHash } from '@spinajs/authz-ir';
import type { PolicyIR } from '@spinajs/authz-ir';
import type { AuthzSection, Manifest, SourceRef } from '@spinajs/manifest';

export const src = (pkg = 'app'): SourceRef => ({ file: 'src/x.ts', line: 1, col: 1, package: pkg });

const assignment = { kind: 'tuples', store: 'authz_assignment' } as const;
const config = { origin: 'config:authz' };

/** `clerk` on `$global` reads invoices; `accountant` on an org reads and approves the org's invoices. */
export function twoRoleIR(): PolicyIR {
  return {
    version: 1,
    types: {
      user: { relations: {}, permissions: {} },
      $global: { relations: { clerk: { allowed: ['user'], source: assignment } }, permissions: {} },
      org: {
        relations: { parent: { allowed: ['$global'], source: { kind: 'ancestor', via: 'org' } }, accountant: { allowed: ['user'], source: assignment } },
        permissions: { clerk: { tupleToUserset: { tupleset: 'parent', computed: 'clerk' } }, can_read: { union: [{ computed: 'accountant' }, { computed: 'clerk' }] }, can_approve: { computed: 'accountant' } },
      },
      invoice: {
        relations: { parent: { allowed: ['org'], source: { kind: 'column', model: 'Invoice', column: 'org_id' } } },
        permissions: { read: { tupleToUserset: { tupleset: 'parent', computed: 'can_read' } }, approve: { tupleToUserset: { tupleset: 'parent', computed: 'can_approve' } } },
      },
    },
    permissions: {
      'invoice:read': { type: 'invoice', relation: 'read', list: true, source: config },
      'invoice:approve': { type: 'invoice', relation: 'approve', list: false, source: config },
    },
    caveats: {},
    combine: { default: { algorithm: 'deny-overrides' } },
    principal: { ceiling: true, delegation: true, ancestry: 'parent', roles: { clerk: [{ type: '$global', relation: 'clerk' }], accountant: [{ type: 'org', relation: 'accountant' }] } },
    opaque: [],
  };
}

export function authzSection(over: Partial<AuthzSection> = {}): AuthzSection {
  return { resources: [], permissions: [], entryPoints: [], findings: [], ignores: [], flow: { entryPoints: 0, unresolvedRoots: 0, opaqueCalls: 0, externalCalls: 0, foreignModelQueries: 0 }, ...over };
}

export function withPolicy(ir: PolicyIR, over: Partial<AuthzSection> = {}): AuthzSection {
  return authzSection({ ir: canonicalize(ir), policyHash: policyHash(ir), ...over });
}

export function manifestWith(over: Partial<Manifest> = {}): Manifest {
  return {
    manifestVersion: 2,
    app: { name: 'app', version: '1.0.0', root: '.', outDir: 'lib' },
    packages: [], services: [], values: [], controllers: [], socketControllers: [], socketContracts: [],
    configModules: [], configUsages: [], models: [], migrations: [], schedules: [], commands: [], queueMessages: [],
    schemas: {}, diagnostics: [], generatedAt: '2026-01-01T00:00:00.000Z', hash: 'a'.repeat(64),
    ...over,
  };
}
