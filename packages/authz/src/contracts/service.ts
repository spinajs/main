import { AsyncService } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import type { Ceiling, Principal, PrincipalRef, ResourceRef, ResourceType } from './principal.js';
import type { Permission } from './permission.js';
import type { ResourceFilter } from './filter.js';
import type { Decision, DecisionRequest, FieldSet, Trace } from './decision.js';
import type { AuthzAdmin } from './admin.js';
import type { AuthorizationModel, IRCompileContext, ModelSummary } from './model.js';
import type { AccessPlan } from './plan.js';

/** Options of `AuthzService.explain()`. */
export interface ExplainOptions {
  /** Who asked for the explanation: the `explain` audit entry names this principal, and the explained one as `subject`. */
  readonly askedBy?: PrincipalRef;
}

// The @PerChildInstance() implementation is the host's.
export abstract class AuthzService extends AsyncService {
  abstract readonly domain: string; // 'root' or a child domain name
  abstract current(): Principal; // ALS principal, else UNATTENDED
  /** @spinajs run-as */
  abstract runAs<T>(principal: Principal, reason: string, fn: () => Promise<T>): Promise<T>;
  abstract check(req: CheckInput): Promise<Decision>;
  abstract can(principal: Principal, permission: Permission, resource?: ResourceRef | object, subject?: unknown): Promise<boolean>;
  abstract assert(principal: Principal, permission: Permission, resource?: ResourceRef | object, subject?: unknown): Promise<Decision>; // throws AccessDenied
  /** A decision for introspection (admin tools), not an access attempt: never audited, reads and stores no decision cache, models read fresh. Never use it to guard an action: nothing it answers is audited or cached. */
  inspect?(req: CheckInput): Promise<Decision>;
  abstract checkMany(principal: Principal, permissions: readonly Permission[], resource?: ResourceRef | object): Promise<ReadonlyMap<Permission, Decision>>;
  abstract checkAll(principal: Principal, requests: readonly { readonly permission: Permission; readonly resource: ResourceRef }[]): Promise<readonly Decision[]>;
  abstract accessPlan(principal: Principal, permission: Permission, type: ResourceType, env?: Readonly<Record<string, unknown>>): Promise<AccessPlan>;
  abstract filter(principal: Principal, permission: Permission, type: ResourceType): Promise<ResourceFilter>;
  abstract filterNow(principal: Principal, permission: Permission, type: ResourceType): ResourceFilter | undefined; // undefined => a model needs IO
  abstract explain(req: CheckInput, options?: ExplainOptions): Promise<Decision>; // trace on, all models evaluated
  abstract summary(principal: Principal, at?: ResourceRef): Promise<AccessSummary>;
  /** The path a check of `ref` walks: `[ref, ...ancestors, GLOBAL]`; null for an unknown resource. Optional: test doubles may leave it out. */
  ancestors?(ref: ResourceRef): Promise<readonly ResourceRef[] | null>;
  /** Holder's combined permission set at `at` (all models, incl. ABAC) strictly contains target's; impersonation rule (B26). */
  abstract covers(holder: Principal, target: Principal, at?: ResourceRef): Promise<boolean>;
  abstract preload(principal: Principal): Promise<void>;
  abstract invalidate(tags: readonly string[]): void;
  abstract models(): readonly AuthorizationModel[];
  /** The context `toIR` of a model of this domain compiles with: its `authz.<model>` config and the domain's permission registry. */
  irContext?(model: AuthorizationModel): IRCompileContext;
  /** This domain's AuthzAdmin; (await AuthzDomains.service(name)).admin() reaches a per-domain variant (§6.6.1). */
  abstract admin(): AuthzAdmin;
  /**
   * Writes an entry to the DecisionAudit this domain picked at boot (`authz.audit.service`, `authz.domains.<name>.audit.service`,
   * else the last registered), for a host that audits an access of its own. A kind the domain turns off (`audit.denials`, `runAs`, `unscoped`)
   * is dropped, as the engine drops its own. Never throws: a failing audit, or a service not resolved or disposed, is logged. Optional: test doubles may leave it out.
   */
  audit?(entry: Parameters<DecisionAudit['record']>[0]): void;
}

export type CheckInput = Omit<DecisionRequest, 'resource'> & { readonly resource?: ResourceRef | object };

/** The root domain: the DI root container. */
export const ROOT_DOMAIN = 'root';

/** What AuthzDomains.create accepts as a domain name (a JSON schema / RegExp source). */
export const DOMAIN_NAME_PATTERN = '^[A-Za-z0-9_.-]{1,64}$';

export interface DomainIdentity {
  readonly name: string;
  readonly parent?: string;
}

// Root singleton; the implementation is the host's.
export abstract class AuthzDomains {
  abstract create(name: string, parent?: string): IContainer; // child of 'root' by default
  abstract container(name: string): IContainer;
  // Async: a domain's models are registered after create(), and AuthzService is an AsyncService.
  abstract service(name: string): Promise<AuthzService>;
  /** The AuthzService of a domain once it has booted, else undefined. Never boots one; `service()` does. */
  abstract resolved(name: string): AuthzService | undefined;
  abstract names(): readonly string[];
  /** The domain a container belongs to; undefined for a container that is not a domain. */
  abstract describe(container: IContainer): DomainIdentity | undefined;
  /** Domain names from 'root' to `name`; throws AuthzConfigError for a domain that does not exist. */
  abstract lineage(name: string): readonly string[];
}

export interface AccessSummary {
  readonly principal: PrincipalRef;
  readonly ceiling?: Ceiling;
  readonly models: readonly ModelSummary[];
  readonly permissions: ReadonlyArray<{ name: Permission; conditional: boolean; fields?: FieldSet }>; // GLOBAL, combined
}

export abstract class DecisionCache {
  abstract get(key: string): Decision | undefined;
  abstract set(key: string, d: Decision, tags: readonly string[], ttlMs: number): void;
  abstract invalidate(tags: readonly string[]): void;
}

export interface AuthzChange {
  readonly domain?: string;
  readonly tags: readonly string[];
  readonly actor?: PrincipalRef;
  readonly at: Date;
  /**
   * Set on a change a bus delivers to its own process only, because that process may have missed changes (it could not
   * listen yet, or its transport lost deliveries). It was never published: a subscriber that forwards changes out of the
   * process skips it.
   */
  readonly local?: true;
}

export abstract class ChangeBus {
  abstract publish(change: AuthzChange): Promise<void>;
  abstract subscribe(fn: (c: AuthzChange) => void): () => void;
}

export interface AccessChangedEvent {
  /** Present only when exact: no changed scope has descendants. Absent means "refetch everything". */
  readonly objects?: readonly ResourceRef[];
}

/** Principal keys a change affects, or '*' for every session. */
export abstract class ChangeAudience {
  abstract audience(change: AuthzChange): Promise<{ readonly principals: readonly string[] | '*'; readonly objects?: readonly ResourceRef[] }>;
}

export abstract class AccessPushTransport {
  abstract readonly name: string;
  abstract push(principals: readonly string[] | '*', event: AccessChangedEvent): Promise<void>;
}

export abstract class DecisionAudit {
  // 'admin': one entry per AuthzAdmin command. `subject`: on an `explain` entry asked for by another principal, the
  // principal explained (a PrincipalRef; not the request's `subject` row).
  abstract record(e: { kind: 'deny' | 'runAs' | 'unscoped' | 'explain' | 'system' | 'admin'; principal: PrincipalRef; subject?: PrincipalRef; permission?: Permission; resource?: ResourceRef; reason?: string; trace?: Trace; command?: unknown }): void | Promise<void>;
}
