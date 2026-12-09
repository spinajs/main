import { DecisionLogTap, FALSE, PermissionRegistryImpl, TRUE } from '@spinajs/authz';
import type { ChangeKind, DecisionLog, DecisionRecord, PrincipalRef } from '@spinajs/authz';
import { abacToIR } from '@spinajs/authz-abac';
import { canonicalize, mergeFragments, policyHash } from '@spinajs/authz-ir';
import type { PolicyIR, ReplayDeps } from '@spinajs/authz-ir';
import type { ChangeReader } from '@spinajs/replay';

import { PolicyRowSplicer } from '../../src/abac/index.js';
import { trailReplay } from '../../src/index.js';
import type { KindLayout } from '../../src/index.js';

/** Lane L's commit lag of these tests; a decision is taken 4 × WINDOW after the writes around it. */
export const WINDOW = 100;
export const LIMITS = { maxChanges: 1000, maxKeys: 1000, maxDepth: 8, maxCalls: 10_000, clockSkewMs: 50, commitLagMs: WINDOW, timeoutMs: 15_000 };

export const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
export const user = (id: string): PrincipalRef => ({ type: 'user', id });

/** The ABAC model's IR when `stores` hold its policies, as `AbacModel.toIR` compiles it with `stored: 'opaque'`. */
export function storedIR(stores: readonly string[]): PolicyIR {
  const registry = new PermissionRegistryImpl();
  registry.register([{ name: 'doc:read' }, { name: 'doc:write' }], 'test');
  registry.freeze();
  return mergeFragments([abacToIR([], registry, { storedStores: stores })]).ir;
}

/** The record the tap writes for an allowed or denied `doc:read` of `doc:<id>` under `ir`. */
export async function recordOf(ir: PolicyIR, id: string, allowed: boolean): Promise<DecisionRecord> {
  const out: DecisionRecord[] = [];
  const sink: DecisionLog = { write: (r) => Promise.resolve(void out.push(...r)) };
  const tap = new DecisionLogTap({ domain: 'default', sink, mode: 'all', allowSampleRate: 1, captureInputs: false, batch: { size: 1, flushMs: 1000 }, policy: { policyHash: () => policyHash(ir) }, log: { error: () => undefined } });
  const resource = { type: 'doc', id };
  const decision = { allowed, permission: 'doc:read', resource, principal: user('ann'), residual: allowed ? TRUE : FALSE, fields: { read: [], write: [] }, roles: {}, domain: 'default' };
  tap.onDecision({ principal: { ...user('ann'), authenticated: true, source: 'test', attributes: {} }, permission: 'doc:read', resource, env: {} }, decision, { env: {}, attributes: [], relations: [], modelVersions: {} }, { cached: false, durationMs: 3 });
  await tap.flush();
  return out[0];
}

/** `replayDecision`'s dependencies with the row splicer alone, over the history `reader` holds. */
export function depsOf(ir: PolicyIR, reader: ChangeReader, limits: Partial<typeof LIMITS> = {}): ReplayDeps {
  const splicer = new PolicyRowSplicer();
  return {
    ...trailReplay(reader, new Map<ChangeKind, KindLayout>([['policy', splicer.layout]])),
    loadPolicy: (h) => Promise.resolve(h === policyHash(ir) ? canonicalize(ir) : undefined),
    contributors: [],
    splicers: [splicer],
    limits: { ...LIMITS, ...limits },
  };
}

/** An `authz_policy` row image as sqlite holds it: JSON columns as their text, a permit of `doc:read` unless `over` says otherwise. */
export function policyRow(over: Readonly<Record<string, unknown>> & { readonly id: string }): Record<string, unknown> {
  return {
    effect: 'permit',
    permissions: '["doc:read"]',
    resource_types: null,
    principal_types: null,
    actor_types: null,
    scope_type: '$global',
    scope_id: '',
    condition: null,
    fields: null,
    reason: null,
    priority: null,
    expires_at: null,
    created_by: 'user:root',
    created_at: '2026-11-17T11:00:00.000Z',
    ...over,
  };
}
