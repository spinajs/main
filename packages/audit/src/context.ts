import { AsyncLocalStorage } from 'node:async_hooks';
import { DI } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { UNATTENDED, principalKey } from '@spinajs/principal';
import { isPlainObject } from '@spinajs/util';

import { AUDIT_WIDTHS } from './contracts.js';

const TRACE_ID = /^[0-9a-f]{32}$/;

// @spinajs/tenancy's TENANT_ID_PATTERN: the scope is read from the store by name, and audit does not depend on tenancy.
const TENANT_ID = /^[a-z0-9_-]{1,64}$/;

const DECISION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// @spinajs/idempotency's idempotencyKey(): the scoped SHA-256 hex, never the client's own text.
const SCOPED_KEY = /^[0-9a-f]{64}$/;

export abstract class AuditContext {
  abstract actor(): string;
  abstract onBehalfOf(): string | undefined;
  abstract traceId(): string | undefined;
  abstract origin(): string | undefined;
  tenant(): string | undefined {
    return undefined;
  }
  decisionId(): string | undefined {
    return undefined;
  }
  idempotencyKey(): string | undefined {
    return undefined;
  }
}

type Ref = Record<string, unknown> & { readonly type: string; readonly id: string | number };

const isRef = (v: unknown): v is Ref => isPlainObject(v) && typeof v.type === 'string' && (typeof v.id === 'string' || typeof v.id === 'number');
const keyOf = (ref: Ref): string => principalKey({ type: ref.type, id: String(ref.id) }).slice(0, AUDIT_WIDTHS.actor);

// Resolved on every call, never cached: see packages/log/src/context.ts.
const store = (): Record<string, unknown> | undefined => (DI.resolve(AsyncLocalStorage) as AsyncLocalStorage<Record<string, unknown>>).getStore();

function effectivePrincipal(): Ref | undefined {
  const s = store();
  const authz: unknown = s?.Principal;
  if (isRef(authz)) return authz;
  const authn: unknown = s?.AuthnPrincipal;
  return isRef(authn) ? authn : undefined;
}

/**
 * The request store http, authn and authz share: authz's `Principal` (runAs included), else authn's `AuthnPrincipal`; http's `traceId`;
 * the client address; the tenant scope; authz's `AuthzDecision`; the scoped `IdempotencyKey`.
 */
export class AmbientAuditContext extends AuditContext {
  actor(): string {
    const principal = effectivePrincipal();
    return principal === undefined ? principalKey(UNATTENDED) : keyOf(principal);
  }

  onBehalfOf(): string | undefined {
    const principal = effectivePrincipal();
    const impersonation: unknown = principal?.authn;
    const impersonator: unknown = isPlainObject(impersonation) ? impersonation.impersonator : undefined;
    if (isRef(impersonator)) return keyOf(impersonator);
    const delegator: unknown = principal?.onBehalfOf;
    if (isRef(delegator)) return keyOf(delegator);
    // Under runAs the effective principal is the elevated one; authn's is still the signed-in person.
    const authn: unknown = store()?.AuthnPrincipal;
    return principal !== undefined && isRef(authn) && keyOf(authn) !== keyOf(principal) ? keyOf(authn) : undefined;
  }

  traceId(): string | undefined {
    const id = store()?.traceId;
    return typeof id === 'string' && TRACE_ID.test(id) ? id : undefined;
  }

  origin(): string | undefined {
    const s = store();
    const address = typeof s?.ClientIp === 'string' && s.ClientIp !== '' ? s.ClientIp : s?.realIp;
    return typeof address === 'string' && address !== '' ? address.slice(0, AUDIT_WIDTHS.origin) : undefined;
  }

  /** The tenant scope `@spinajs/tenancy` keeps in the store: the tenant id, '*' across all tenants, nothing without a scope. */
  override tenant(): string | undefined {
    const scope: unknown = store()?.Tenant;
    if (!isPlainObject(scope)) return undefined;
    if (scope.kind === 'all') return typeof scope.reason === 'string' && scope.reason !== '' ? '*' : undefined;
    const tenant: unknown = scope.kind === 'tenant' ? scope.tenant : undefined;
    const id: unknown = isPlainObject(tenant) ? tenant.id : undefined;
    return typeof id === 'string' && TENANT_ID.test(id) ? id : undefined;
  }

  /** The allowing decision of the entry point's `@Access` (authz-http, http-socket); none under runAs, which drops it. */
  override decisionId(): string | undefined {
    const decision: unknown = store()?.AuthzDecision;
    const id: unknown = isPlainObject(decision) ? decision.id : undefined;
    return typeof id === 'string' && DECISION_ID.test(id) ? id : undefined;
  }

  /** The scoped key an `@Idempotent` route or an idempotent socket command left on the store. */
  override idempotencyKey(): string | undefined {
    const key: unknown = store()?.IdempotencyKey;
    return typeof key === 'string' && SCOPED_KEY.test(key) ? key : undefined;
  }
}

const AMBIENT = new AmbientAuditContext();

/** The `AuditContext` registered in the lineage of `container`, else the ambient one. */
export function auditContext(container: IContainer = DI.RootContainer): AuditContext {
  return container.hasRegistered(AuditContext) ? container.resolve(AuditContext) : AMBIENT;
}
