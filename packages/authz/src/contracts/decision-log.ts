import type { Permission } from './permission.js';
import type { ResourceRef } from './principal.js';
import type { DecisionReadSet } from './tap.js';
import type { AuthzService } from './service.js';

/** What a replay needs of a principal to narrow like the engine did; never its attributes or authn. */
export interface PrincipalFactsRecord {
  type: string;
  id: string;
  ceiling?: { roles?: string[]; permissions?: string[]; resources?: Array<{ type: string; id?: string }>; expiresAt?: string };
  onBehalfOf?: PrincipalFactsRecord;
  delegation?: 'intersect' | 'inherit';
  /** principalKey() of each companion. */
  companions?: string[];
}

/**
 * The read set in the tagged form `inputsHash` hashed, so a stored copy re-hashes to it: `undefined` is `"<undefined>"`,
 * a non-finite number `"<number:NaN>"`, a bigint `"<bigint>"` (its value is not kept), a Date its ISO string, a cycle
 * `"<cycle>"`. A string equal to a tag reads the same as the value it stands for.
 */
export interface CapturedInputs extends DecisionReadSet {
  /** The exact strings `inputsHash` hashed for the principal and the actor. */
  principalState: string | null;
  actorState: string | null;
}

/** One logged decision (G13); `inputsHash` lets a replay prove it saw the same inputs (G14). */
export interface DecisionRecord {
  /** UUIDv7, the `Decision.id` of the decision and the `decisionId` of its 403. */
  id: string;
  /** ISO instant of the check. */
  at: string;
  traceId?: string;
  spanId?: string;
  domain: string;
  /** principalKey() of the principal the decision names, and of its actor. */
  principal: string;
  actor?: string;
  permission: Permission;
  resource: ResourceRef;
  allowed: boolean;
  reason?: string;
  cached: boolean;
  /** `PolicyHashSource.policyHash(domain)`, `'unknown'` while none is registered. */
  policyHash: string;
  modelVersions: Record<string, string>;
  /** SHA-256 (hex) of the canonical inputs the decision read. */
  inputsHash: string;
  /**
   * Authorization facts of the principal and actor, without attributes and authn. Absent on records logged before they
   * existed, and when a principal's facts exceed 4 KB, form a delegation cycle or hold a malformed field.
   */
  facts?: { principal: PrincipalFactsRecord; actor?: PrincipalFactsRecord };
  /** Wall clock when the tap recorded (ISO); `at` may be the caller's `env.now`. Replay's T. */
  loggedAt?: string;
  /** The engine's `meta.durationMs`: how long before `loggedAt` the decision's reads may have happened. */
  durationMs?: number;
  /** Only with `authz.decisionLog.captureInputs`. */
  inputs?: CapturedInputs;
  /** The tenant scope of the check (`@spinajs/tenancy`): the tenant id, '*' across all tenants; absent with no scope. Not part of `inputsHash`. */
  tenant?: string;
}

/** Where decision records go; writes are batched and a failed write never fails a check. */
export abstract class DecisionLog {
  public abstract write(records: DecisionRecord[]): Promise<void>;
}

/** A page of the records logged from `from` to `to`, both inclusive; the next page starts `afterId` the last one. */
export interface DecisionLogQuery {
  readonly from: Date;
  readonly to: Date;
  readonly allowed?: boolean;
  /** principalKey() */
  readonly principal?: string;
  readonly permission?: Permission;
  readonly domain?: string;
  readonly afterId?: string;
  /** 1 to 1000. */
  readonly limit: number;
  /** Every tenant's records; refused by tenancy-orm inside a narrower scope. */
  readonly allScopes?: true;
}

export interface DecisionLogSummary {
  readonly total: number;
  readonly denied: number;
  readonly byPermission: Readonly<Record<string, { readonly allowed: number; readonly denied: number }>>;
}

/**
 * Reads the decision log by time. Confined to the tenant scope it runs in: inside a tenant it reads that tenant's
 * records only (not those logged outside any scope or across tenants). Outside any tenant scope (and inside
 * `runAcrossTenants`) every read sees every tenant's records; `allScopes` states that intent and is refused inside a
 * tenant. The confinement is `@spinajs/tenancy-orm`'s; without it every read sees every tenant. Not registered by
 * `@spinajs/authz`.
 */
export abstract class DecisionLogReader {
  /** Ordered by id: UUIDv7, so by the time the decision was made. */
  public abstract list(query: DecisionLogQuery): Promise<readonly DecisionRecord[]>;

  public abstract summary(range: { readonly from: Date; readonly to: Date; readonly domain?: string; readonly allScopes?: true }): Promise<DecisionLogSummary>;
}

/**
 * The hash of the policy a domain decides under. The policy IR (`@spinajs/authz-ir`) and the policy version store
 * register one; until then records carry `'unknown'`.
 */
export abstract class PolicyHashSource {
  public abstract policyHash(domain: string): string | undefined;
  /** Awaited by the host once a domain with a decision log has booted, before its service resolves. */
  public prepare?(domain: string, service: AuthzService): Promise<void>;
}

/** The trace a decision is made in; telemetry registers one so records carry trace ids and spans the decision id. */
export abstract class DecisionTraceContext {
  public abstract current(): { readonly traceId: string; readonly spanId: string } | undefined;
  /** Marks the active span with `spina.authz.decision_id`. */
  public abstract annotate(decisionId: string): void;
}
